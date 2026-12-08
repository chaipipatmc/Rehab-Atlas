import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Public copy must describe the real process (2026-12-08, CEO brief D):
// enquiries are read by the Rehab-Atlas team and shared only with the
// centre(s) the team selects. There are no confidentiality agreements with
// centres and listings are not "vetted"/"verified", so those claims must not
// appear on public pages or in the inquiry form.

const ROOTS = [join(process.cwd(), "src", "app"), join(process.cwd(), "src", "components")];
const SKIP = new Set(["admin", "api"]);
const BANNED = [/confidentiality agreement/i, /\bvetted\b/i, /verified partner/i, /verified rehab/i];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP.has(name)) out.push(...walk(full));
    } else if (/\.(tsx?|mdx?)$/.test(name)) out.push(full);
  }
  return out;
}

describe("public copy makes no unsupported trust claims", () => {
  it("no banned phrases in public pages or components", () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        readFileSync(file, "utf8")
          .split("\n")
          .forEach((line, i) => {
            if (BANNED.some((re) => re.test(line))) hits.push(`${relative(process.cwd(), file).split(sep).join("/")}:${i + 1}`);
          });
      }
    }
    expect(hits).toEqual([]);
  });

  it("inquiry consent states who reads and receives the enquiry", () => {
    const form = readFileSync(join(process.cwd(), "src", "components", "leads", "inquiry-form.tsx"), "utf8");
    expect(form).toContain(
      "I understand that my information is encrypted, read by the Rehab-Atlas team, and shared only with the treatment centre(s) the team selects for my enquiry.",
    );
  });
});
