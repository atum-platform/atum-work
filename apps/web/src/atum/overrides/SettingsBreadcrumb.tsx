import { msg, useGT, useMessages } from "gt-react";

import { SETTINGS_SECTION_LABELS } from "../../components/settings/settingsSearch";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../../components/WorkspaceBreadcrumb";
import { hostsSettingsFrame } from "../hostSettings";

const SETTINGS_LABEL = msg("Settings");
const WORK_PREFERENCES_LABEL = msg("Work preferences");

const SETTINGS_BREADCRUMB_LABELS: Readonly<Record<string, string>> = {
  ...SETTINGS_SECTION_LABELS,
  "/settings/diagnostics": msg("Diagnostics"),
  "/settings/open-source-licenses": msg("Open source licenses"),
};

function settingsBreadcrumbLabel(pathname: string): string | null {
  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  return SETTINGS_BREADCRUMB_LABELS[normalizedPathname] ?? null;
}

export function SettingsBreadcrumb({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const sectionLabel = settingsBreadcrumbLabel(pathname);
  const hosted = hostsSettingsFrame();
  const rootLabel = hosted ? WORK_PREFERENCES_LABEL : SETTINGS_LABEL;

  return (
    <WorkspaceBreadcrumb
      ariaLabel={hosted ? gt`Work preferences breadcrumb` : gt`Settings breadcrumb`}
    >
      {sectionLabel ? (
        <>
          <WorkspaceBreadcrumbItem>{m(rootLabel)}</WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
        </>
      ) : null}
      <WorkspaceBreadcrumbItem current className="truncate">
        {m(sectionLabel ?? rootLabel)}
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
}
