import type { ReviewCommentContext } from "../reviewCommentContext";

export function buildSlideReviewComment(input: {
  id: string;
  filePath: string;
  slideIndex: number;
  slideCount: number;
  text?: string;
}): ReviewCommentContext {
  const slideIndex = Math.max(1, Math.trunc(input.slideIndex));
  const slideCount = Math.max(slideIndex, Math.trunc(input.slideCount));
  const sectionId = `file:${input.filePath}`.slice(0, 255);
  return {
    id: input.id,
    sectionId,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
    sectionTitle: "Slide feedback",
    filePath: input.filePath,
    startIndex: slideIndex,
    endIndex: slideIndex,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
    rangeLabel: `Slide ${slideIndex}`,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored in the review comment record sent to the agent
    text: input.text?.trim() || `Slide ${slideIndex} of ${slideCount}`,
    diff: "",
  };
}
