"use client";

import Link from "next/link";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WHO_FOR_OPTIONS, AGE_RANGE_OPTIONS, URGENCY_OPTIONS, BUDGET_OPTIONS } from "@/lib/constants";
import { ArrowRight, Sparkles } from "lucide-react";
import { trackEvent } from "@/lib/track-event";
import {
  INQUIRY_DRAFT_KEY,
  SUBMIT_UNAVAILABLE_MESSAGE,
  browserStorage,
  classifySubmit,
  clearDraft,
  notifyDraftChange,
  parseDraft,
  saveDraft,
  subscribeDraftChanges,
} from "@/lib/submit-fallback";

/** Body sent to /api/leads (also what is kept on-device if sending fails). */
interface InquiryPayload {
  name: string;
  email: string;
  phone?: string;
  country?: string;
  who_for?: string;
  age_range?: string;
  concern: string;
  urgency?: string;
  preferred_center_id?: string;
  budget?: string;
  consent: boolean;
  request_call: boolean;
}

export interface InquiryPrefill {
  name?: string;
  email?: string;
  phone?: string;
  who_for?: string;
  age_range?: string;
  urgency?: string;
  budget?: string;
  concern?: string;
  assessment_id?: string;
}

interface InquiryFormProps {
  centerId?: string;
  centerName?: string;
  prefill?: InquiryPrefill;
}

export function InquiryForm({ centerId, centerName, prefill }: InquiryFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // An inquiry that could not be sent earlier (backend down), kept only in
  // this browser so the visitor can send it again without retyping. Read via
  // useSyncExternalStore: null on the server, the stored string on the client.
  const draftRaw = useSyncExternalStore(
    subscribeDraftChanges,
    () => browserStorage()?.getItem(INQUIRY_DRAFT_KEY) ?? null,
    () => null
  );
  const draft = useMemo(() => {
    const saved = parseDraft<InquiryPayload>(draftRaw);
    // Only offer it on the form it came from (same center, or the generic form).
    if (!saved || (saved.payload.preferred_center_id || "") !== (centerId || "")) return null;
    return saved.payload;
  }, [draftRaw, centerId]);
  // Remount the form when a draft appears/disappears so defaultValues apply.
  const formKey = draft ? "draft" : "fresh";
  const hasPrefill = Boolean(prefill?.email || prefill?.concern);

  const fields = draft
    ? {
        name: draft.name,
        email: draft.email,
        phone: draft.phone,
        who_for: draft.who_for,
        age_range: draft.age_range,
        urgency: draft.urgency,
        budget: draft.budget,
        concern: draft.concern,
        country: draft.country,
      }
    : { ...prefill, country: undefined as string | undefined };

  async function send(data: InquiryPayload) {
    setLoading(true);
    setError("");
    trackEvent("inquiry_submit_attempt");

    let status: number | null = null;
    let body: { error?: string } = {};
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      status = res.status;
      body = await res.json().catch(() => ({}));
    } catch {
      status = null; // never reached the server (offline / connection reset)
    }

    const outcome = classifySubmit(status);
    if (outcome === "ok") {
      clearDraft(browserStorage(), INQUIRY_DRAFT_KEY);
      notifyDraftChange();
      router.push("/inquiry/success");
      return;
    }
    if (outcome === "unavailable") {
      saveDraft(browserStorage(), INQUIRY_DRAFT_KEY, data);
      notifyDraftChange();
      setError(SUBMIT_UNAVAILABLE_MESSAGE);
    } else {
      setError(body.error || "Failed to submit inquiry");
    }
    setLoading(false);
  }

  function discardDraft() {
    clearDraft(browserStorage(), INQUIRY_DRAFT_KEY);
    notifyDraftChange();
    setError("");
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();

    const formData = new FormData(e.currentTarget);
    const data: InquiryPayload = {
      name: formData.get("name") as string,
      email: formData.get("email") as string,
      phone: (formData.get("phone") as string) || undefined,
      country: (formData.get("country") as string) || undefined,
      who_for: (formData.get("who_for") as string) || undefined,
      age_range: (formData.get("age_range") as string) || undefined,
      concern: formData.get("concern") as string,
      urgency: (formData.get("urgency") as string) || undefined,
      preferred_center_id: centerId || undefined,
      budget: (formData.get("budget") as string) || undefined,
      consent: formData.get("consent") === "on",
      request_call: formData.get("request_call") === "on",
    };

    await send(data);
  }

  return (
    <form key={formKey} onSubmit={handleSubmit} className="space-y-6">
      {draft && (
        <div className="bg-amber-50 rounded-xl p-4 space-y-3" role="status">
          <p className="text-sm text-foreground">
            Your inquiry has not been sent yet. We kept your answers on this
            device only, so you can send them again without retyping.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={loading}
              onClick={() => send(draft)}
              className="rounded-full gradient-primary text-white"
            >
              {loading ? "Sending..." : "Send saved inquiry"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={discardDraft}
              className="rounded-full"
            >
              Discard
            </Button>
          </div>
        </div>
      )}

      {hasPrefill && !draft && (
        <div className="bg-primary/5 rounded-xl p-4 flex gap-3">
          <Sparkles className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-medium text-foreground">
              We&apos;ve pre-filled this form from your assessment.
            </p>
            <p className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
              Review below, edit anything that&apos;s changed, and submit when ready.
            </p>
          </div>
        </div>
      )}

      {centerName && (
        <div className="bg-primary/5 rounded-xl p-3">
          <p className="text-sm text-foreground">
            Inquiring about: <strong>{centerName}</strong>
          </p>
        </div>
      )}

      {/* Personal Info */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="name" className="text-xs uppercase tracking-wider text-muted-foreground">Name</Label>
          <Input
            id="name"
            name="name"
            required
            defaultValue={fields.name || ""}
            autoComplete="name"
            placeholder="A first name or alias is fine"
            className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border"
          />
        </div>
        <div>
          <Label htmlFor="email" className="text-xs uppercase tracking-wider text-muted-foreground">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            required
            defaultValue={fields.email || ""}
            autoComplete="email"
            className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="phone" className="text-xs uppercase tracking-wider text-muted-foreground">Phone / WhatsApp</Label>
          <Input
            id="phone"
            name="phone"
            defaultValue={fields.phone || ""}
            autoComplete="tel"
            className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border"
          />
        </div>
        <div>
          <Label htmlFor="country" className="text-xs uppercase tracking-wider text-muted-foreground">Country</Label>
          <Input
            id="country"
            name="country"
            defaultValue={fields.country || ""}
            autoComplete="country-name"
            className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border"
          />
        </div>
      </div>

      {/* Details */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label className="text-xs uppercase tracking-wider text-muted-foreground">Who needs help?</Label>
          <Select name="who_for" defaultValue={fields.who_for || undefined}>
            <SelectTrigger className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border">
              <SelectValue placeholder="Select..." />
            </SelectTrigger>
            <SelectContent>
              {WHO_FOR_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs uppercase tracking-wider text-muted-foreground">Age Range</Label>
          <Select name="age_range" defaultValue={fields.age_range || undefined}>
            <SelectTrigger className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border">
              <SelectValue placeholder="Select..." />
            </SelectTrigger>
            <SelectContent>
              {AGE_RANGE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div>
        <Label htmlFor="concern" className="text-xs uppercase tracking-wider text-muted-foreground">What&apos;s going on?</Label>
        <Textarea
          id="concern"
          name="concern"
          required
          minLength={10}
          defaultValue={fields.concern || ""}
          placeholder="Describe the situation in your own words — what's happening, who it's for, and anything specific you'd like us to know..."
          className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border min-h-[120px]"
          rows={5}
        />
        <p className="text-[11px] text-muted-foreground mt-1.5">
          A few sentences is plenty. A specialist reads every inquiry personally.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label className="text-xs uppercase tracking-wider text-muted-foreground">Urgency</Label>
          <Select name="urgency" defaultValue={fields.urgency || undefined}>
            <SelectTrigger className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border">
              <SelectValue placeholder="Select urgency..." />
            </SelectTrigger>
            <SelectContent>
              {URGENCY_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="text-xs uppercase tracking-wider text-muted-foreground">Monthly Budget Range</Label>
          <Select name="budget" defaultValue={fields.budget || undefined}>
            <SelectTrigger className="mt-2 bg-surface-container-low border-0 rounded-xl ghost-border">
              <SelectValue placeholder="Select range..." />
            </SelectTrigger>
            <SelectContent>
              {BUDGET_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Request Call */}
      <div className="flex items-center gap-3 p-3.5 rounded-xl bg-surface-container-low ghost-border">
        <Checkbox id="request_call" name="request_call" />
        <Label htmlFor="request_call" className="text-sm text-foreground cursor-pointer">
          Request a discreet call from a specialist
        </Label>
      </div>

      {/* Consent */}
      <div className="flex items-start gap-3">
        <Checkbox id="consent" name="consent" required className="mt-0.5" />
        <Label htmlFor="consent" className="text-xs text-muted-foreground leading-relaxed cursor-pointer">
          I consent to Rehab-Atlas processing my data according to the{" "}
          <Link prefetch={false} href="/pages/privacy-policy" className="text-primary underline">Privacy Policy</Link>.
          I understand that my information is encrypted, read by the Rehab-Atlas team, and shared only with the treatment centre(s) the team selects for my enquiry.
        </Label>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <Button
        type="submit"
        className="w-full rounded-full h-12 gradient-primary text-white hover:opacity-90 transition-opacity duration-300"
        disabled={loading}
      >
        {loading ? "Submitting..." : hasPrefill ? "Confirm & Submit" : "Submit Inquiry"}
        <ArrowRight className="ml-2 h-4 w-4" />
      </Button>
      <p className="text-[11px] text-muted-foreground text-center leading-relaxed -mt-2">
        Confidential — reviewed by a Rehab-Atlas specialist, never sent directly to a center.
        Typical response within 2&ndash;4 hours.
      </p>
    </form>
  );
}
