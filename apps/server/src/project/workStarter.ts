// oxlint-disable-next-line effecttsgo/node-builtin-import -- Read the host-staged skill from the sidecar environment.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolve absolute host-staged skill paths.
import * as NodePath from "node:path";
import type { WorkDocumentFormat, WorkStarterFile } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { officeStarters } from "@t3tools/shared/workOfficeStarters";

const starterFormats = {
  docx: {
    name: "Untitled.docx",
    exampleName: "project-brief.docx",
    skill: "work-document",
    description: "Create and revise editable Word documents.",
    instructions:
      "Use native Word headings, paragraphs, lists, and tables, and keep all text editable. Use the Python authoring runtime and helper paths injected in turn context when configured, and verify pagination and margins before finishing.",
  },
  xlsx: {
    name: "Untitled.xlsx",
    exampleName: "q4-budget-model.xlsx",
    skill: "work-spreadsheet",
    description: "Create and revise editable Excel workbooks.",
    instructions:
      "Use live Excel formulas for derived values (never hardcode computed totals), native charts for visualizations, and clean formatting. Use the Python runtime and XLSX validator command injected in turn context when configured to recalculate formulas and confirm zero formula errors.",
  },
  pptx: {
    name: "Untitled.pptx",
    exampleName: "investor-pitch-deck.pptx",
    skill: "work-slides",
    description: "Create and revise editable PowerPoint slides.",
    instructions:
      "Use editable text and shapes, preserve any supplied slide master or theme, and keep all content cleanly within slide bounds. Use the Python runtime and PPTX validator command injected in turn context when configured to render and inspect slides before finishing.",
  },
  svg: {
    name: "Untitled.svg",
    exampleName: "q4-deck.html",
    skill: "work-design",
    description: "Create and revise editable HTML and SVG designs.",
    instructions:
      "Use editable, self-contained HTML or SVG with system fonts and clear visual hierarchy. Exclude scripts, external network resources, and embedded documents unless requested. Atum Work generates the preview automatically when the design is saved.",
  },
} satisfies Record<
  WorkDocumentFormat,
  { name: string; exampleName: string; skill: string; description: string; instructions: string }
>;

const blankDesign =
  '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"/>\n';

// The Desktop sidecar supplies this internal runtime path alongside its IPC channel.
export function workDesignSkillPath() {
  const staged = process.env.ATUM_WORK_DESIGN_SKILL;
  return staged && NodePath.isAbsolute(staged) ? staged : undefined;
}

const workDesignSkill = Effect.fn("Work.readDesignSkill")(function* () {
  const staged = workDesignSkillPath();
  if (!staged) return undefined;
  const skill = yield* Effect.tryPromise({
    try: () => NodeFSP.readFile(staged, "utf8"),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  return skill?.trim() ? skill : undefined;
});

export const workStarterFile = (format: WorkDocumentFormat): WorkStarterFile => ({
  format,
  relativePath: starterFormats[format].name,
});

export const prepareWorkStarter = Effect.fn("Work.prepareStarter")(function* (
  folder: string,
  format: WorkDocumentFormat,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const starter = starterFormats[format];
  const body = [
    `The starting file for this Work session is \`${starter.name}\`.`,
    "Concrete authoring runtime paths (Python runtime, PPTX/XLSX validators, and document/design helpers) are injected in turn context when configured on the host. If a required tool is unavailable, report what is missing clearly and preserve the starting file.",
    `When editing an existing open file, keep editing it in place unless asked for a new copy. When creating a new deliverable, choose a short semantic filename matching the topic (such as \`${starter.exampleName}\`) instead of leaving every new output named \`${starter.name}\`, and link the saved file by its absolute path in Markdown so it opens in the side panel.`,
    starter.instructions,
  ].join("\n\n");
  const stagedSkill = format === "svg" ? yield* workDesignSkill() : undefined;
  const skill =
    stagedSkill ??
    [
      "---",
      `name: ${starter.skill}`,
      `description: ${starter.description}`,
      "---",
      "",
      body,
      "",
    ].join("\n");
  const skillDirectory = path.join(folder, ".claude", "skills", starter.skill);
  const exclusive = { flag: "wx" } as const;
  yield* fs.makeDirectory(skillDirectory, { recursive: true });
  yield* fs.writeFileString(path.join(skillDirectory, "SKILL.md"), skill, exclusive);
  yield* fs.writeFileString(
    path.join(folder, "CLAUDE.md"),
    `Invoke the ${starter.skill} skill when working on the document in this session.\n\n${body}\n`,
    exclusive,
  );
  const agentGuide =
    format === "svg" ? `Read .claude/skills/${starter.skill}/SKILL.md before authoring.\n\n` : "";
  yield* fs.writeFileString(path.join(folder, "AGENTS.md"), agentGuide + body + "\n", exclusive);
  const file = path.join(folder, starter.name);
  // Publish a fully written file without replacing an existing user document. A
  // same-volume hard link is atomic and fails with EEXIST even on a concurrent create.
  yield* Effect.scoped(
    Effect.gen(function* () {
      const staging = yield* fs.makeTempDirectoryScoped({
        directory: folder,
        prefix: ".atum-starter-",
      });
      const tempFile = path.join(staging, starter.name);
      yield* format === "svg"
        ? fs.writeFileString(tempFile, blankDesign, exclusive)
        : fs.writeFile(tempFile, Buffer.from(officeStarters[format], "base64"), exclusive);
      yield* fs.link(tempFile, file);
    }),
  );
});
