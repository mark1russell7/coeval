import ci from "../../../workflow-github/corpus/template/ci.yml?raw";
import pages from "../../../workflow-github/corpus/template/pages.yml?raw";
import reusableCi from "../../../workflow-github/corpus/template/reusable-ci.yml?raw";
import security from "../../../workflow-github/corpus/template/security.yml?raw";
import lockfile from "../../../workflow-github/corpus/template/reusable-lockfile.yml?raw";

/** A workflow file of the corpus of the GitHub add-on, for the builder page. */
export interface WorkflowSample {
  readonly id: string;
  readonly label: string;
  readonly text: string;
}

/** The files of the corpus that the builder page offers. Each one round-trips byte for byte. */
export const WORKFLOW_SAMPLES: readonly WorkflowSample[] = [
  { id: "ci", label: "ci.yml: calls a shared CI", text: ci },
  { id: "reusable-ci", label: "reusable-ci.yml: the shared CI", text: reusableCi },
  { id: "pages", label: "pages.yml: builds a site", text: pages },
  { id: "security", label: "security.yml: security scans", text: security },
  { id: "reusable-lockfile", label: "reusable-lockfile.yml: lockfile checks", text: lockfile },
];
