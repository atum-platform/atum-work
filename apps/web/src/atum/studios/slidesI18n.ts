/**
 * The presentation engine's own chrome (slide strip, canvas, notes panel, slideshow, proposal
 * review) in the app's language: BetterOffice's shipped locale for it, with the locked W3 Slides
 * strings laid over the entries that mean the same thing, so the studio says one thing one way.
 * Engine placeholders (`{current}`) are passed through the locked positional strings.
 */
import { deepMerge, en, ja, vi, zhCN, zhTW, type Translations } from "@betteroffice/pptx-i18n";

import {
  formatWorkCoworkW3Copy,
  type WorkCoworkW3Key,
  type WorkCoworkW3Locale,
} from "../workCoworkW3Copy.logic";

const ENGINE_LOCALES: Record<WorkCoworkW3Locale, Translations> = {
  en,
  vi,
  ja,
  zh: zhCN,
  "zh-Hant": zhTW,
};

export function slidesEngineTranslations(locale: WorkCoworkW3Locale): Translations {
  const t = (key: WorkCoworkW3Key, ...args: string[]) =>
    formatWorkCoworkW3Copy(key, locale, ...args);
  const locked = {
    toolbar: {
      bold: t("work.cowork.w3.slides.toolbarBold"),
      italic: t("work.cowork.w3.slides.toolbarItalic"),
      underline: t("work.cowork.w3.slides.toolbarUnderline"),
      fontFamily: t("work.cowork.w3.slides.toolbarFontFamily"),
      fontSize: t("work.cowork.w3.slides.toolbarFontSize"),
      textColor: t("work.cowork.w3.slides.toolbarTextColor"),
      fillColor: t("work.cowork.w3.slides.toolbarShapeFill"),
      borderColor: t("work.cowork.w3.slides.toolbarShapeOutline"),
      addTextBox: t("work.cowork.w3.slides.toolbarInsertTextBox"),
      textBoxTool: t("work.cowork.w3.slides.toolbarInsertTextBox"),
      shapeTool: t("work.cowork.w3.slides.toolbarInsertShape"),
      insertImage: t("work.cowork.w3.slides.toolbarInsertImage"),
      addSlide: t("work.cowork.w3.slides.addSlideAction"),
      newSlide: t("work.cowork.w3.slides.addSlideAction"),
      deleteSlide: t("work.cowork.w3.slides.deleteSlideAction"),
      present: t("work.cowork.w3.slides.startSlideshowAction"),
      groups: { alignment: t("work.cowork.w3.slides.toolbarAlignment") },
    },
    commands: { duplicateSlide: t("work.cowork.w3.slides.duplicateSlideAction") },
    slides: {
      panelLabel: t("work.cowork.w3.slides.slideRailAriaLabel"),
      canvasLabel: t("work.cowork.w3.slides.slideCounter", "{current}", "{total}"),
    },
    presentation: {
      exit: t("work.cowork.w3.slides.exitSlideshowAction"),
      previousSlide: t("work.cowork.w3.slides.previousSlideAction"),
      nextSlide: t("work.cowork.w3.slides.nextSlideAction"),
    },
    notes: {
      panelLabel: t("work.cowork.w3.slides.speakerNotesLabel"),
      placeholder: t("work.cowork.w3.slides.speakerNotesPlaceholder"),
    },
    proposals: {
      accept: t("work.cowork.w3.slides.acceptProposalAction"),
      reject: t("work.cowork.w3.slides.rejectProposalAction"),
    },
  };
  return deepMerge(
    deepMerge(en as Record<string, unknown>, ENGINE_LOCALES[locale] as Record<string, unknown>),
    locked,
  ) as Translations;
}
