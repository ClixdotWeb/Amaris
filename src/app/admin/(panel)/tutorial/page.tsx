import { PageHeader } from "@/components/admin/ui";
import { tutorialChapters, tutorialPosterUrl, tutorialVideoUrl } from "@/lib/admin/tutorial";
import { TutorialPlayer } from "./TutorialPlayer";

export const metadata = { title: "Tutorial" };

export default function TutorialPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Help"
        title="Admin tutorial"
        description="A 10-minute guided tour of the admin panel: orders, dispatch, products, stock and settings. Click a chapter to jump straight to it."
      />
      <TutorialPlayer src={tutorialVideoUrl} poster={tutorialPosterUrl} chapters={tutorialChapters} />
    </div>
  );
}
