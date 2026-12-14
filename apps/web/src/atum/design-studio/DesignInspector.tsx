/**
 * The design inspector (plan 6.3): OpenDesign's ManualEditPanel rebuilt on Atum kit components.
 * Every field commits one allow-listed patch through the same adapter as the frame's own edits;
 * nothing here writes the file directly. Copy is the locked `work.cowork.w3.design.*` set.
 */
import { InfoIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";

import type { WorkCoworkW3Copy } from "../workCoworkW3Copy";
import { isAllowedLinkHref } from "./designEdit.logic";

/** What the frame reported about the selected element, already bounded by the studio. */
export interface DesignSelectedTarget {
  readonly id: string;
  readonly kind: "text" | "link" | "image" | "container";
  readonly label: string;
  readonly tagName: string;
  readonly outerHtml: string;
  readonly fields: {
    readonly text?: string;
    readonly href?: string;
    readonly src?: string;
    readonly alt?: string;
  };
  readonly styles: Readonly<Record<string, string>>;
  /** The element exists in the source at this revision (G-6 (2)). */
  readonly static: boolean;
}

export type DesignInspectorPatch =
  | { readonly kind: "set-text"; readonly value: string }
  | { readonly kind: "set-style"; readonly styles: Readonly<Record<string, string>> }
  | { readonly kind: "set-image"; readonly src: string; readonly alt: string }
  | { readonly kind: "set-link"; readonly text: string; readonly href: string };

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section
      className="flex flex-col gap-2 border-t border-border/60 px-3 py-3"
      aria-label={props.title}
    >
      <h3 className="text-xs font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** A text field that commits on Enter or when it loses focus, once per changed value. */
function Field(props: {
  readonly label: string;
  readonly name: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly onCommit: (value: string) => void;
  readonly invalid?: boolean;
  readonly disabled?: boolean;
}) {
  const [draft, setDraft] = useState(props.value);
  const [seen, setSeen] = useState(props.value);
  if (seen !== props.value) {
    setSeen(props.value);
    setDraft(props.value);
  }
  const commit = () => {
    if (draft !== props.value) props.onCommit(draft);
  };
  const id = `work-design-field-${props.name}`;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{props.label}</Label>
      <Input
        id={id}
        nativeInput
        size="compact"
        value={draft}
        placeholder={props.placeholder}
        aria-invalid={props.invalid === true ? true : undefined}
        disabled={props.disabled}
        data-work-design-field={props.name}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
    </div>
  );
}

const STYLE_FIELDS = {
  typography: [
    ["fontFamily", "work.cowork.w3.design.fieldFontFamily"],
    ["fontSize", "work.cowork.w3.design.fieldFontSize"],
    ["fontWeight", "work.cowork.w3.design.fieldFontWeight"],
    ["lineHeight", "work.cowork.w3.design.fieldLineHeight"],
  ],
  colors: [
    ["color", "work.cowork.w3.design.fieldTextColor"],
    ["backgroundColor", "work.cowork.w3.design.fieldBackgroundColor"],
  ],
  spacing: [
    ["padding", "work.cowork.w3.design.fieldPadding"],
    ["margin", "work.cowork.w3.design.fieldMargin"],
  ],
  layout: [
    ["width", "work.cowork.w3.design.fieldWidth"],
    ["height", "work.cowork.w3.design.fieldHeight"],
    ["textAlign", "work.cowork.w3.design.fieldAlignment"],
  ],
} as const;

export function DesignInspector(props: {
  readonly copy: WorkCoworkW3Copy;
  readonly target: DesignSelectedTarget | null;
  readonly disabled: boolean;
  readonly onPatch: (patch: DesignInspectorPatch) => void;
}) {
  const { copy, target } = props;
  const [text, setText] = useState(target?.fields.text ?? "");
  const [textFor, setTextFor] = useState(target);
  const [image, setImage] = useState({
    src: target?.fields.src ?? "",
    alt: target?.fields.alt ?? "",
  });
  const [linkInvalid, setLinkInvalid] = useState(false);
  if (textFor !== target) {
    setTextFor(target);
    setText(target?.fields.text ?? "");
    setImage({ src: target?.fields.src ?? "", alt: target?.fields.alt ?? "" });
    setLinkInvalid(false);
  }
  const styleSection = (title: string, fields: ReadonlyArray<readonly [string, string]>) =>
    target === null ? null : (
      <Section title={title}>
        {fields.map(([name, key]) => (
          <Field
            key={name}
            name={name}
            label={copy(key as Parameters<WorkCoworkW3Copy>[0])}
            value={target.styles[name] ?? ""}
            disabled={props.disabled}
            onCommit={(value) => props.onPatch({ kind: "set-style", styles: { [name]: value } })}
          />
        ))}
      </Section>
    );

  return (
    <aside
      className="flex w-72 shrink-0 flex-col overflow-y-auto border-s border-border/60 bg-background"
      aria-label={copy("work.cowork.w3.design.inspectorTitle")}
      data-work-design-inspector=""
    >
      <header className="flex flex-col gap-1.5 px-3 py-2.5">
        <h2 className="text-sm font-medium">{copy("work.cowork.w3.design.inspectorTitle")}</h2>
        {target === null ? (
          <p className="text-xs text-muted-foreground">
            {copy("work.cowork.w3.design.inspectorEmptyState")}
          </p>
        ) : (
          <Badge variant="outline" size="sm" data-work-design-selection={target.id}>
            {copy("work.cowork.w3.design.selectionElementBadge", target.label)}
          </Badge>
        )}
      </header>
      {target !== null && !target.static ? (
        <div role="note" className="mx-3 mb-2 flex gap-2 rounded-md bg-muted/50 p-2 text-xs">
          <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <div className="flex flex-col gap-0.5">
            <span className="font-medium">{copy("work.cowork.w3.design.runtimeElementTitle")}</span>
            <span className="text-muted-foreground">
              {copy("work.cowork.w3.design.runtimeElementShort")}
            </span>
          </div>
        </div>
      ) : null}
      {target === null || !target.static ? null : (
        <>
          {target.kind === "text" || target.kind === "link" ? (
            <Section title={copy("work.cowork.w3.design.sectionText")}>
              <Label htmlFor="work-design-field-text">
                {copy("work.cowork.w3.design.fieldTextContent")}
              </Label>
              <Textarea
                id="work-design-field-text"
                data-work-design-field="text"
                value={text}
                disabled={props.disabled}
                onChange={(event) => setText(event.currentTarget.value)}
                onBlur={() => {
                  if (text === (target.fields.text ?? "")) return;
                  if (target.kind === "link") {
                    props.onPatch({ kind: "set-link", text, href: target.fields.href ?? "" });
                  } else {
                    props.onPatch({ kind: "set-text", value: text });
                  }
                }}
              />
            </Section>
          ) : null}
          {styleSection(copy("work.cowork.w3.design.sectionTypography"), STYLE_FIELDS.typography)}
          {styleSection(copy("work.cowork.w3.design.sectionColors"), STYLE_FIELDS.colors)}
          {styleSection(copy("work.cowork.w3.design.sectionSpacing"), STYLE_FIELDS.spacing)}
          {styleSection(copy("work.cowork.w3.design.sectionLayout"), STYLE_FIELDS.layout)}
          {target.kind === "image" ? (
            <Section title={copy("work.cowork.w3.design.sectionImage")}>
              <Field
                name="src"
                label={copy("work.cowork.w3.design.fieldImageSource")}
                value={image.src}
                disabled={props.disabled}
                onCommit={(src) => setImage((current) => ({ ...current, src }))}
              />
              <Field
                name="alt"
                label={copy("work.cowork.w3.design.fieldImageAltText")}
                value={image.alt}
                disabled={props.disabled}
                onCommit={(alt) => setImage((current) => ({ ...current, alt }))}
              />
              <Button
                size="compact"
                variant="outline"
                disabled={props.disabled}
                data-work-design-replace-image=""
                onClick={() => props.onPatch({ kind: "set-image", src: image.src, alt: image.alt })}
              >
                {copy("work.cowork.w3.design.fieldImageReplaceAction")}
              </Button>
            </Section>
          ) : null}
          {target.kind === "link" ? (
            <Section title={copy("work.cowork.w3.design.sectionLink")}>
              <Field
                name="href"
                label={copy("work.cowork.w3.design.fieldLinkUrl")}
                placeholder={copy("work.cowork.w3.design.fieldLinkPlaceholder")}
                value={target.fields.href ?? ""}
                invalid={linkInvalid}
                disabled={props.disabled}
                onCommit={(href) => {
                  if (!isAllowedLinkHref(href)) {
                    setLinkInvalid(true);
                    return;
                  }
                  setLinkInvalid(false);
                  props.onPatch({ kind: "set-link", text: target.fields.text ?? "", href });
                }}
              />
              {linkInvalid ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {copy("work.cowork.w3.design.fieldLinkInvalidError")}
                </p>
              ) : null}
            </Section>
          ) : null}
        </>
      )}
    </aside>
  );
}
