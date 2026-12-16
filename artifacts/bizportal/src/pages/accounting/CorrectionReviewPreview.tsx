import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toCorrectionReviewDisplay, toCorrectionReviewLifecycleDisplay } from "@/lib/correctionReviewPreview";

/**
 * Unmounted presentation candidate. The parent must provide a verified DEV preview.
 * No API calls, auth changes, approval or financial mutation are implemented here.
 */
export function CorrectionReviewPreview({ packet, records }: { packet: unknown; records?: unknown }) {
  const review = toCorrectionReviewDisplay(packet);
  const lifecycle = toCorrectionReviewLifecycleDisplay(packet, records);
  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle>Koreksi duplikasi Sport Center</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">DEV · Baca-saja</Badge>
          <Badge variant="secondary">Posting ditahan</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p role="status" className="font-medium">{review.title}</p>
        <p className="text-sm text-muted-foreground">{review.detail}</p>
        {review.state === "review-only" && (
          <>
            <ul className="ml-4 list-disc space-y-1 text-sm">
              {review.requirements.map((requirement) => <li key={requirement}>{requirement}</li>)}
            </ul>
            <div className="space-y-1 border-t pt-3">
              <p className="font-medium">{lifecycle.title}</p>
              <p className="text-sm text-muted-foreground">{lifecycle.detail}</p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
