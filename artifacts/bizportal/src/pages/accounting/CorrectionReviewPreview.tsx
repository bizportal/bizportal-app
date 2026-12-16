import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toCorrectionReviewDisplay } from "@/lib/correctionReviewPreview";

/**
 * Unmounted presentation candidate. The parent must provide a verified DEV preview.
 * No API calls, auth changes, approval or financial mutation are implemented here.
 */
export function CorrectionReviewPreview({ packet }: { packet: unknown }) {
  const review = toCorrectionReviewDisplay(packet);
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
          <ul className="ml-4 list-disc space-y-1 text-sm">
            {review.requirements.map((requirement) => <li key={requirement}>{requirement}</li>)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
