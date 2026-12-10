import { notFound, permanentRedirect } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { createPublicClient } from "@/lib/supabase/server";
import { throwIfUnavailable } from "@/lib/supabase/timeout";
import { articleImageSources, canOptimizeImage } from "@/lib/images";
import { BASE_URL } from "@/lib/site";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ArrowRight, BookOpen } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { isValidElement, type ReactNode } from "react";
import type { Metadata } from "next";
import type { Components } from "react-markdown";
import { ArticleJsonLd, BreadcrumbJsonLd, MedicalWebPageJsonLd, FAQJsonLd, HowToJsonLd } from "@/components/shared/json-ld";
import { inferPillar, getPillarCta } from "@/lib/pillars";

// ISR: published articles change rarely. revalidate alone is enough — we used
// to also set dynamic = "force-static" for an extra perf nudge, but it
// hijacks notFound() and permanentRedirect() handling (returns 200 for both
// instead of 404 / 308), which broke the blog_redirects flow after the dedup
// merge. Standard ISR caches readers correctly and still produces a sub-300ms
// edge HIT on warm paths.
export const revalidate = 86400;
// Supabase calls are bounded (8s each) — fail fast instead of the 300s default.
export const maxDuration = 60;
export const dynamicParams = true;

// No paths at build time, but declaring generateStaticParams makes this an
// ISR route: each slug is rendered on first request and then cached
// (revalidate above). Without it Next renders the route dynamically on every
// request (Cache-Control: private, no-store), seen in production 2026-12-08.
export async function generateStaticParams(): Promise<{ slug: string }[]> {
  return [];
}

interface PageProps {
  params: Promise<{ slug: string }>;
}

// Featured image marker: `![featured](url)` or `![featured](url "Alt text")`.
// The optional title attribute carries descriptive alt text for accessibility
// + image SEO; older articles without a title fall back to the article title.
function extractFeaturedImage(content: string | null): { url: string; alt: string | null } | null {
  if (!content) return null;
  const match = content.match(/!\[featured\]\(([^\s)]+)(?:\s+"([^"]*)")?\)/);
  if (!match) return null;
  return { url: match[1], alt: match[2] || null };
}

function stripFeaturedImage(content: string | null): string {
  if (!content) return "";
  return content.replace(/!\[featured\]\([^\s)]+(?:\s+"[^"]*")?\)\n?\n?/, "");
}

function estimateReadTime(content: string | null): string {
  if (!content) return "3 min read";
  const words = content.split(/\s+/).length;
  const mins = Math.max(3, Math.ceil(words / 200));
  return `${mins} min read`;
}

/**
 * Extract FAQs from article markdown.
 * Content-creator prompts end articles with:
 *   ## Frequently Asked Questions
 *   ### Question 1
 *   Answer body...
 *   ### Question 2
 *   Answer body...
 *
 * Returns up to 8 FAQs for FAQPage JSON-LD (AISO).
 */
function extractFaqs(content: string | null): { question: string; answer: string }[] {
  if (!content) return [];

  // Find the FAQ section heading (case-insensitive, allows "Faqs" / "FAQ" variants)
  const faqSectionMatch = content.match(
    /##\s+(?:Frequently\s+Asked\s+Questions|FAQs?)\s*\n([\s\S]+?)(?=\n##\s|$)/i,
  );
  if (!faqSectionMatch) return [];

  const section = faqSectionMatch[1];

  // Parse ### Question → answer pairs
  const faqs: { question: string; answer: string }[] = [];
  const itemRegex = /###\s+(.+?)\n([\s\S]+?)(?=\n###\s|$)/g;
  let match;
  while ((match = itemRegex.exec(section)) !== null) {
    const question = match[1].trim().replace(/[?:]*$/, "?");
    // Strip markdown formatting from answer body for clean JSON-LD
    const answer = match[2]
      .trim()
      .replace(/\*\*([^*]+)\*\*/g, "$1") // bold
      .replace(/\*([^*]+)\*/g, "$1") // italic
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // links → text only
      .replace(/\s+/g, " ")
      .trim();
    if (question && answer && answer.length > 10) {
      faqs.push({ question, answer });
    }
  }
  return faqs.slice(0, 8);
}

/**
 * Heuristic check: is this article a step-by-step "how to" guide that should
 * emit HowTo JSON-LD? Triggers when the title starts with "how to" or when the
 * body has explicit step-pattern H2s ("Step 1:", "Step 2:", …).
 */
function isHowToArticle(title: string, content: string | null): boolean {
  if (/^how\s+to\b/i.test(title)) return true;
  if (!content) return false;
  const stepHeadings = (content.match(/^##\s+step\s+\d+/gim) || []).length;
  return stepHeadings >= 3;
}

/**
 * Extract steps for HowTo schema. We treat every H2 between the intro and the
 * FAQ section as a step, taking the first paragraph under each as the step
 * text. Step names mirror the heading slug so the JSON-LD step `url` lines up
 * with the page's anchor IDs.
 */
function extractHowToSteps(
  content: string | null,
): { name: string; text: string; anchor: string }[] {
  if (!content) return [];

  // Strip the FAQ tail so its ### questions aren't treated as step bodies.
  const faqIdx = content.search(/##\s+(?:Frequently\s+Asked\s+Questions|FAQs?)\b/i);
  const body = faqIdx > -1 ? content.slice(0, faqIdx) : content;

  const steps: { name: string; text: string; anchor: string }[] = [];
  const h2Regex = /^##\s+(.+?)\n([\s\S]+?)(?=\n##\s|$)/gm;
  let match;
  while ((match = h2Regex.exec(body)) !== null) {
    const name = match[1].trim();
    if (!name) continue;
    // First non-empty paragraph in the section becomes the step text.
    const firstPara = match[2]
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .find((p) => p && !/^!\[/.test(p) && !/^###/.test(p));
    if (!firstPara) continue;
    const text = firstPara
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (text.length < 30) continue;
    const anchor = name
      .toLowerCase()
      .replace(/[^\w\s-]/g, "")
      .replace(/\s+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60);
    steps.push({ name, text, anchor });
  }

  return steps.slice(0, 12);
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const supabase = createPublicClient();
  const metaRes = await supabase
    .from("pages")
    .select("title, meta_title, meta_description, content, published_at")
    .eq("slug", slug)
    .eq("page_type", "blog")
    .eq("status", "published")
    .single();
  throwIfUnavailable(metaRes, "blog metadata");
  const { data: post } = metaRes;

  if (!post) return { title: "Article Not Found" };

  const featured = extractFeaturedImage(post.content);

  return {
    title: post.meta_title || post.title,
    description: post.meta_description || undefined,
    alternates: {
      canonical: `${BASE_URL}/blog/${slug}`,
    },
    openGraph: {
      type: "article",
      ...(post.published_at ? { publishedTime: post.published_at } : {}),
      authors: ["Rehab-Atlas Editorial Team"],
      ...(featured
        ? { images: [{ url: featured.url, alt: featured.alt || post.title }] }
        : {}),
    },
  };
}

// Flatten a React children tree to plain text so we can derive a stable
// anchor slug for each heading. Needed for jump-links, table-of-contents, and
// featured-snippet eligibility.
function flattenChildren(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(flattenChildren).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return flattenChildren(node.props.children);
  }
  return "";
}

function headingSlug(node: ReactNode): string {
  return flattenChildren(node)
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

// Custom markdown components for premium rendering
const blogMdComponents: Components = {
  h1: ({ children }) => (
    <h1 id={headingSlug(children)} className="font-serif text-2xl md:text-3xl font-semibold text-foreground leading-snug mt-0 mb-6 pb-4 border-b border-[#e0e4e6] scroll-mt-24">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 id={headingSlug(children)} className="font-serif text-xl md:text-2xl font-semibold text-foreground leading-snug mt-10 mb-4 pl-4 border-l-4 border-[#45636b] scroll-mt-24">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 id={headingSlug(children)} className="font-serif text-lg md:text-xl font-semibold text-[#45636b] leading-snug mt-8 mb-3 scroll-mt-24">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="text-sm md:text-base text-[#5a6a70] leading-relaxed mb-4">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="list-disc pl-5 space-y-2 mb-5 text-sm md:text-base text-[#5a6a70]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="list-decimal pl-5 space-y-2 mb-5 text-sm md:text-base text-[#5a6a70]">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-relaxed">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  a: ({ href, children }) => (
    <a href={href} className="text-[#45636b] font-medium hover:underline underline-offset-4">
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-4 border-[#45636b] bg-[#45636b]/5 rounded-r-xl py-3 px-5 my-6 not-italic text-foreground font-normal">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-[#e0e4e6] my-10" />,
  img: ({ src, alt }) => {
    // Unsplash URLs get a sized src + srcset (see articleImageSources).
    const img = articleImageSources(typeof src === "string" ? src : null);
    return (
      <img
        src={img.src}
        srcSet={img.srcSet}
        sizes={img.sizes}
        alt={alt || ""}
        loading="lazy"
        decoding="async"
        className="rounded-xl shadow-md my-6 w-full"
      />
    );
  },
};

export default async function BlogPostPage({ params }: PageProps) {
  const { slug } = await params;
  const supabase = createPublicClient();

  const postRes = await supabase
    .from("pages")
    .select("*, author_center:centers(name, slug)")
    .eq("slug", slug)
    .eq("page_type", "blog")
    .eq("status", "published")
    .single();
  // A timeout must not fall through to notFound(): that would cache a 404 for
  // a live article for the whole 24h revalidate window.
  throwIfUnavailable(postRes, "blog post");
  const { data: post } = postRes;

  if (!post) {
    // Article isn't currently published. Check the redirects table — if this
    // slug was merged into another canonical article (auto-dedup cleanup),
    // 301 to the canonical slug to preserve SEO link equity.
    const redirectRes = await supabase
      .from("blog_redirects")
      .select("target_slug")
      .eq("slug", slug)
      .maybeSingle();
    throwIfUnavailable(redirectRes, "blog redirect");
    const { data: redirect } = redirectRes;
    if (redirect?.target_slug) {
      permanentRedirect(`/blog/${redirect.target_slug}`);
    }
    notFound();
  }

  const authorCenter = post.author_center as { name: string; slug: string } | null;
  const isPartnerArticle = post.author_type === "partner";

  const featured = extractFeaturedImage(post.content);
  const featuredImage = featured?.url ?? null;
  const featuredAlt = featured?.alt ?? null;
  const cleanContent = stripFeaturedImage(post.content);
  const faqs = extractFaqs(post.content);
  const howToSteps = isHowToArticle(post.title, post.content)
    ? extractHowToSteps(post.content)
    : [];

  // Fetch related articles — tag-relevant first (shared tags keep readers in
  // the same pillar), topped up with latest when there aren't enough matches.
  const postTags = (post.tags as string[] | null) || [];
  let related: { slug: string; title: string; meta_description: string | null; content: string | null }[] = [];
  if (postTags.length > 0) {
    const { data: tagged } = await supabase
      .from("pages")
      .select("slug, title, meta_description, content")
      .eq("page_type", "blog")
      .eq("status", "published")
      .neq("slug", slug)
      .overlaps("tags", postTags)
      .order("published_at", { ascending: false })
      .limit(3);
    related = tagged || [];
  }
  if (related.length < 3) {
    const { data: latest } = await supabase
      .from("pages")
      .select("slug, title, meta_description, content")
      .eq("page_type", "blog")
      .eq("status", "published")
      .neq("slug", slug)
      .order("published_at", { ascending: false })
      .limit(6);
    const seen = new Set(related.map((r) => r.slug));
    for (const r of latest || []) {
      if (related.length >= 3) break;
      if (!seen.has(r.slug)) related.push(r);
    }
  }

  // Split the article at a mid-point H2 so we can place an inline assessment
  // CTA where engaged readers actually are, instead of only after the footer.
  const pillar = inferPillar(post.title, undefined, post.tags as string[] | null);
  const pillarCta = getPillarCta(pillar.slug);
  const assessmentHref = `/assessment?utm_source=blog&utm_medium=article_cta&utm_campaign=${pillar.slug}&utm_content=${encodeURIComponent(post.slug)}`;

  let contentTop = cleanContent;
  let contentBottom: string | null = null;
  {
    const headingPositions: number[] = [];
    const re = /\n##\s+(?!Frequently\s+Asked\s+Questions|FAQs?\b)/gi;
    let m;
    while ((m = re.exec(cleanContent)) !== null) headingPositions.push(m.index);
    if (headingPositions.length >= 3) {
      const mid = cleanContent.length / 2;
      const splitAt = headingPositions.reduce((best, pos) =>
        Math.abs(pos - mid) < Math.abs(best - mid) ? pos : best
      );
      contentTop = cleanContent.slice(0, splitAt);
      contentBottom = cleanContent.slice(splitAt);
    }
  }


  return (
    <div className="bg-surface min-h-screen">
      <ArticleJsonLd
        title={post.title}
        description={post.meta_description ?? undefined}
        image={featuredImage ?? undefined}
        datePublished={post.published_at ?? undefined}
        dateModified={post.updated_at ?? undefined}
        author={
          isPartnerArticle && authorCenter
            ? authorCenter.name
            : "Rehab-Atlas Editorial Team"
        }
        authorType={isPartnerArticle && authorCenter ? "Organization" : "Organization"}
        authorUrl={
          isPartnerArticle && authorCenter
            ? `${BASE_URL}/centers/${authorCenter.slug}`
            : BASE_URL
        }
        // No reviewedBy: articles are not reviewed by named clinicians, so we
        // must not claim it in structured data (YMYL). Re-add only with a
        // real, named reviewer.
        url={`${BASE_URL}/blog/${post.slug}`}
      />
      <MedicalWebPageJsonLd
        title={post.title}
        description={post.meta_description ?? undefined}
        url={`${BASE_URL}/blog/${post.slug}`}
        datePublished={post.published_at ?? undefined}
        dateModified={post.updated_at ?? undefined}
      />
      {faqs.length > 0 && <FAQJsonLd faqs={faqs} />}
      {howToSteps.length >= 3 && (
        <HowToJsonLd
          name={post.title}
          description={post.meta_description ?? undefined}
          url={`${BASE_URL}/blog/${post.slug}`}
          image={featuredImage ?? undefined}
          steps={howToSteps}
        />
      )}
      <BreadcrumbJsonLd
        items={[
          { name: "Home", url: BASE_URL },
          { name: "Education", url: `${BASE_URL}/blog` },
          { name: post.title, url: `${BASE_URL}/blog/${post.slug}` },
        ]}
      />
      {/* Hero Image */}
      {featuredImage && (
        <div className="container mx-auto px-4 sm:px-6 max-w-3xl">
          <div className="relative w-full aspect-[2/1] max-h-[320px] rounded-2xl overflow-hidden">
            <Image
              src={featuredImage}
              alt={featuredAlt || post.title}
              fill
              sizes="(max-width: 768px) 100vw, 768px"
              priority
              unoptimized={!canOptimizeImage(featuredImage)}
              className="object-cover object-center"
            />
          </div>
        </div>
      )}

      {/* Article Header */}
      <section className={`${featuredImage ? "mt-6" : "bg-surface-bright py-8"}`}>
        <div className="container mx-auto px-4 sm:px-6 max-w-3xl">
          <Link href="/blog" className="inline-flex items-center gap-1.5 text-xs text-primary hover:text-primary-dim transition-colors duration-300 mb-4 md:mb-6">
            <ArrowLeft className="h-3 w-3" />
            Back to Education
          </Link>

          <div className="flex items-center gap-2 mb-3 md:mb-4">
            <BookOpen className="h-4 w-4 text-primary" />
            <span className="text-[10px] uppercase tracking-widest text-primary font-medium">Education</span>
          </div>

          <h1 className="text-headline-lg md:text-display-md font-semibold text-foreground leading-tight">
            {post.title}
          </h1>

          {post.meta_description && (
            <p className="mt-3 md:mt-4 text-sm md:text-base text-muted-foreground leading-relaxed">
              {post.meta_description}
            </p>
          )}

          <div className="mt-4 md:mt-6 flex flex-wrap items-center gap-3 md:gap-4 text-xs text-muted-foreground">
            {post.published_at && (
              <span>
                {new Date(post.published_at).toLocaleDateString("en-US", {
                  month: "long", day: "numeric", year: "numeric",
                })}
              </span>
            )}
            <span className="w-1 h-1 rounded-full bg-muted-foreground" />
            <span>{estimateReadTime(post.content)}</span>
            <span className="w-1 h-1 rounded-full bg-muted-foreground" />
            {isPartnerArticle && authorCenter ? (
              <span>
                Written by{" "}
                <Link href={`/centers/${authorCenter.slug}`} className="text-primary hover:underline font-medium">
                  {authorCenter.name}
                </Link>
              </span>
            ) : (
              <span>Rehab-Atlas Editorial Team</span>
            )}
          </div>

          {/* Tags */}
          {(post.tags as string[] | null)?.length ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {(post.tags as string[]).map((tag) => (
                <Link
                  key={tag}
                  prefetch={false}
                  href={`/blog?tag=${encodeURIComponent(tag)}`}
                  className="text-[10px] font-medium rounded-full px-3 py-1 bg-primary/8 text-primary/80 hover:bg-primary/15 transition-colors duration-200"
                >
                  {tag}
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </section>

      {/* Article Content */}
      <div className="container mx-auto px-4 sm:px-6 py-8 md:py-12 max-w-3xl">
        <article>
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={blogMdComponents}>{contentTop}</ReactMarkdown>

          {/* Inline mid-article CTA — compact, pillar-aware, doesn't break reading flow */}
          {contentBottom && (
            <aside className="my-8 rounded-2xl bg-primary/5 ghost-border p-5 flex flex-col sm:flex-row sm:items-center gap-4 not-prose">
              <div className="flex-1">
                <p className="text-sm font-semibold text-foreground">{pillarCta.headline}</p>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Free &middot; confidential &middot; 3&ndash;5 minutes
                </p>
              </div>
              <Button className="rounded-full px-5 gradient-primary text-white hover:opacity-90 transition-opacity duration-300 flex-shrink-0" asChild>
                <Link href={`${assessmentHref}&utm_term=inline`}>
                  {pillarCta.ctaLabel}
                  <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                </Link>
              </Button>
            </aside>
          )}

          {contentBottom && (
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={blogMdComponents}>{contentBottom}</ReactMarkdown>
          )}
        </article>

        {/* Author Box */}
        {isPartnerArticle && authorCenter ? (
          <div className="mt-10 md:mt-12 bg-surface-container-lowest rounded-2xl p-6 shadow-ambient">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full bg-emerald-600 flex items-center justify-center text-white text-sm font-semibold flex-shrink-0">
                {authorCenter.name.charAt(0)}
              </div>
              <div className="flex-1">
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Written by</p>
                <Link href={`/centers/${authorCenter.slug}`} className="text-base font-semibold text-foreground hover:text-primary transition-colors duration-300">
                  {authorCenter.name}
                </Link>
                {post.author_name && (
                  <p className="text-xs text-muted-foreground mt-0.5">By {post.author_name}</p>
                )}
                <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                  This article was contributed by a verified center partner on Rehab-Atlas.
                  All partner content is reviewed by our editorial team for accuracy and quality.
                </p>
                <Link
                  href={`/centers/${authorCenter.slug}`}
                  className="inline-flex items-center gap-1 text-xs text-primary mt-3 hover:underline"
                >
                  View {authorCenter.name}&apos;s profile on Rehab-Atlas <ArrowRight className="h-3 w-3" />
                </Link>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-10 md:mt-12 bg-surface-container-lowest rounded-2xl p-6 shadow-ambient">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-full gradient-primary flex items-center justify-center text-white text-sm font-semibold flex-shrink-0">
                RA
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">Written by</p>
                <p className="text-base font-semibold text-foreground">Rehab-Atlas Editorial Team</p>
                <p className="text-xs text-muted-foreground mt-2 leading-relaxed">
                  Our editorial team consists of clinical specialists, addiction counselors, and healthcare writers dedicated to providing accurate, evidence-based information.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Disclaimer */}
        <div className="mt-6 bg-surface-container-low rounded-xl p-4 ghost-border">
          <p className="text-[10px] text-muted-foreground leading-relaxed">
            <strong className="text-foreground">Disclaimer:</strong> This article is for educational purposes only and does not constitute medical advice. Always consult a qualified healthcare professional for diagnosis and treatment decisions.
          </p>
        </div>

        {/* Contextual CTA — copy is keyed to this article's pillar so the
            ask is specific ("Find dual-diagnosis-certified centers") instead
            of the generic "Need help finding treatment?" we used to ship.
            Carries a UTM tag so we can attribute assessment starts to the
            blog → assessment funnel and rank pillars by conversion. */}
        <div className="mt-8 md:mt-10 gradient-primary rounded-2xl p-6 md:p-8 text-center text-white">
          <h3 className="text-headline-sm md:text-headline-md font-semibold">{pillarCta.headline}</h3>
          <p className="mt-2 text-xs md:text-sm text-white/80 max-w-md mx-auto leading-relaxed">
            {pillarCta.sub}
          </p>
          <div className="mt-4 md:mt-5 flex justify-center">
            <Button className="rounded-full px-6 bg-white text-foreground hover:bg-white/90" asChild>
              <Link href={assessmentHref}>
                {pillarCta.ctaLabel}
                <ArrowRight className="ml-2 h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>
          <p className="mt-3 text-[11px] text-white/60">
            Private &middot; 3–5 minutes &middot; no center contact without your consent
          </p>
        </div>

        {/* Related Articles */}
        {related && related.length > 0 && (
          <div className="mt-12 md:mt-16">
            <h2 className="text-sm font-semibold text-foreground uppercase tracking-wider mb-5 md:mb-6">
              Related Articles
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {related.map((r) => {
                const relImage = extractFeaturedImage(r.content);
                return (
                  <Link
                    key={r.slug}
                    href={`/blog/${r.slug}`}
                    className="group bg-surface-container-lowest rounded-xl overflow-hidden shadow-ambient hover:shadow-ambient-lg transition-all duration-300"
                  >
                    {relImage && (
                      <div className="relative aspect-[16/9] overflow-hidden">
                        <Image
                          src={relImage.url}
                          alt={relImage.alt || r.title}
                          fill
                          sizes="(max-width: 640px) 100vw, 250px"
                          unoptimized={!canOptimizeImage(relImage.url)}
                          className="object-cover group-hover:scale-105 transition-transform duration-500"
                        />
                      </div>
                    )}
                    <div className="p-4">
                      <h3 className="text-sm font-medium text-foreground group-hover:text-primary transition-colors duration-300 line-clamp-2">
                        {r.title}
                      </h3>
                      <span className="inline-flex items-center gap-1 text-xs text-primary mt-2">
                        Read <ArrowRight className="h-3 w-3" />
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
