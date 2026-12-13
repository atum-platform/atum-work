import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
  ProviderUserInputAnswers,
} from "@t3tools/contracts";

/**
 * Positive question support predicate (§6.9, Astra R2 P1-3).
 *
 * Checked TWICE — at display projection and again at answer acceptance after re-reading
 * the live request row. All conditions must hold; anything unmarked or unsupported is Mac-only.
 */
export function isQuestionAnswerableOnPhone(input: {
  readonly markedPhoneAnswerable: boolean;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest | undefined;
  readonly turnItem: OrchestrationV2TurnItem | undefined;
}): boolean {
  const { markedPhoneAnswerable, runtimeRequest, turnItem } = input;
  if (!markedPhoneAnswerable) return false;
  if (runtimeRequest === undefined || turnItem === undefined) return false;
  if (turnItem.type !== "user_input_request") return false;
  if (runtimeRequest.kind !== "user_input") return false;
  if (runtimeRequest.status !== "pending") return false;
  if (runtimeRequest.responseCapability.type !== "live") return false;
  if (
    (runtimeRequest as { readonly userOnly?: unknown }).userOnly === true ||
    (turnItem as { readonly userOnly?: unknown }).userOnly === true
  ) {
    return false;
  }
  if (turnItem.responseMode !== undefined) return false;
  if (turnItem.questionAnswer !== undefined) return false;

  for (const question of turnItem.questions) {
    if (question.initialAnswer !== undefined) return false;
    for (const option of question.options) {
      if (option.preview !== undefined) return false;
    }
  }
  return true;
}

export interface NativePendingUserInputDraftAnswer {
  readonly selectedOptionValues?: ReadonlyArray<string>;
  readonly customAnswer?: string;
}

function normalizeDraftAnswer(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Mirrors packages/client-runtime/src/state/pendingUserInput.ts verbatim (§9.5 A-9).
function resolveNativeOptionValue(
  question: OrchestrationV2UserInputQuestion,
  value: string,
): string | null {
  if (question.options.some((option) => option.value === value)) {
    return value;
  }
  const label = value.trim();
  return label.length > 0 &&
    question.options.some((option) => option.value === undefined && option.label.trim() === label)
    ? label
    : null;
}

function normalizeNativeSelectedOptionValues(
  question: OrchestrationV2UserInputQuestion,
  value: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .map((entry) => resolveNativeOptionValue(question, entry))
        .filter((entry): entry is string => entry !== null),
    ),
  );
}

function resolveNativePendingUserInputAnswer(
  question: OrchestrationV2UserInputQuestion,
  draft: NativePendingUserInputDraftAnswer | undefined,
): string | ReadonlyArray<string> | null {
  const selectionsRequired =
    question.multiSelect === true &&
    question.required === true &&
    question.minSelections !== undefined;
  const customAnswer =
    question.allowCustomAnswer === false
      ? null
      : question.initialAnswer !== undefined
        ? (draft?.customAnswer ?? null)
        : normalizeDraftAnswer(draft?.customAnswer);
  if (customAnswer !== null && customAnswer.length > 0 && !selectionsRequired) {
    return customAnswer;
  }
  if (question.required === false && question.options.length === 0) {
    return "";
  }
  const selectedOptionValues = normalizeNativeSelectedOptionValues(
    question,
    draft?.selectedOptionValues,
  );
  if (question.multiSelect) {
    if (selectedOptionValues.length === 0) {
      return selectionsRequired ? null : (customAnswer ?? (question.required ? null : []));
    }
    return selectedOptionValues.length >= (question.minSelections ?? 1)
      ? selectedOptionValues
      : null;
  }
  return selectedOptionValues[0] ?? customAnswer;
}

/**
 * Shared native answer construction helper (mirrors `buildPendingUserInputAnswers` in
 * `packages/client-runtime/src/state/pendingUserInput.ts:176-193` verbatim).
 */
export function buildNativePendingUserInputAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  draftAnswers: Readonly<Record<string, NativePendingUserInputDraftAnswer>>,
): ProviderUserInputAnswers | null {
  const entries: Array<[string, string | ReadonlyArray<string>]> = [];
  for (const question of questions) {
    const draft = draftAnswers[question.id];
    const answer = resolveNativePendingUserInputAnswer(question, draft);
    if (answer === null) {
      if (question.required === false) continue;
      return null;
    }
    entries.push([question.id, answer]);
  }
  return Object.fromEntries(entries);
}

export type PhoneAnswerConvertResult =
  | { readonly ok: true; readonly answers: ProviderUserInputAnswers }
  | { readonly ok: false; readonly code: "invalid_answer"; readonly detail: string };

/**
 * Validate and convert phone index answers (`selected` in tap order, `custom`, or `skipped`)
 * into the exact native answer record matching `buildPendingUserInputAnswers` (§9.5, A-9).
 */
export function convertPhoneAnswersToNative(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  phoneAnswers: unknown,
): PhoneAnswerConvertResult {
  if (phoneAnswers === null || typeof phoneAnswers !== "object" || Array.isArray(phoneAnswers)) {
    return { ok: false, code: "invalid_answer", detail: "answers must be a JSON object." };
  }
  const rawRecord = phoneAnswers as Record<string, unknown>;
  const questionById = new Map<string, OrchestrationV2UserInputQuestion>(
    questions.map((q) => [q.id, q]),
  );

  for (const key of Object.keys(rawRecord)) {
    if (!questionById.has(key)) {
      return { ok: false, code: "invalid_answer", detail: `Unknown question id "${key}".` };
    }
  }

  const draftAnswers: Record<string, NativePendingUserInputDraftAnswer> = {};

  for (const [questionId, value] of Object.entries(rawRecord)) {
    const question = questionById.get(questionId);
    if (question === undefined) {
      return { ok: false, code: "invalid_answer", detail: `Unknown question id "${questionId}".` };
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return {
        ok: false,
        code: "invalid_answer",
        detail: `Answer for "${questionId}" must be an object.`,
      };
    }
    const entry = value as Record<string, unknown>;
    const keys = Object.keys(entry);
    if (keys.length !== 1) {
      return {
        ok: false,
        code: "invalid_answer",
        detail: `Answer for "${questionId}" must carry exactly one of selected, custom, or skipped.`,
      };
    }

    const mode = keys[0];
    if (mode === "selected") {
      const selected = entry.selected;
      if (!Array.isArray(selected) || selected.length === 0) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Selected indices for "${questionId}" must be a non-empty array.`,
        };
      }
      if (question.multiSelect !== true && selected.length !== 1) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Single-select question "${questionId}" requires exactly one index.`,
        };
      }
      const seen = new Set<number>();
      const selectedOptionValues: Array<string> = [];
      for (const idx of selected) {
        if (
          typeof idx !== "number" ||
          !Number.isInteger(idx) ||
          idx < 0 ||
          idx >= question.options.length
        ) {
          return {
            ok: false,
            code: "invalid_answer",
            detail: `Option index out of range for "${questionId}".`,
          };
        }
        if (seen.has(idx)) {
          return {
            ok: false,
            code: "invalid_answer",
            detail: `Duplicate option index ${idx} for "${questionId}".`,
          };
        }
        seen.add(idx);
        const option = question.options[idx]!;
        // Exact native rule (A-9): option.value ?? option.label, preserving tap order.
        selectedOptionValues.push(option.value ?? option.label);
      }
      draftAnswers[questionId] = { selectedOptionValues };
      continue;
    }

    if (mode === "custom") {
      if (question.allowCustomAnswer === false) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Custom text is not allowed for "${questionId}".`,
        };
      }
      if (typeof entry.custom !== "string" || entry.custom.trim().length === 0) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Custom text for "${questionId}" must be a non-empty string.`,
        };
      }
      draftAnswers[questionId] = { customAnswer: entry.custom };
      continue;
    }

    if (mode === "skipped") {
      if (entry.skipped !== true) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Skipped marker for "${questionId}" must be true.`,
        };
      }
      if (question.required !== false || question.options.length > 0) {
        return {
          ok: false,
          code: "invalid_answer",
          detail: `Skip is only allowed for optional option-less question "${questionId}".`,
        };
      }
      draftAnswers[questionId] = {};
      continue;
    }

    return {
      ok: false,
      code: "invalid_answer",
      detail: `Unsupported answer field "${mode}" for "${questionId}".`,
    };
  }

  const built = buildNativePendingUserInputAnswers(questions, draftAnswers);
  if (built === null) {
    return {
      ok: false,
      code: "invalid_answer",
      detail: "One or more required questions were left unanswered.",
    };
  }
  return { ok: true, answers: built };
}
