import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { getIn } from "@mark1russell7/workflow";
import { checkGitHub, fromGitHub, moveToEnv, readText, readTrust, scriptInjections, toGitHub } from "./index.ts";

const workflow = (steps: string, more = ""): string => `on: issues\njobs:\n  a:\n    runs-on: ubuntu-latest\n${more}    steps:\n${steps}`;
const scriptAt = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "script"];

describe("script injection", () => {
  test("only a read of the safe list is trusted, and a read of the event is from outside", () => {
    expect(readTrust(["names", "github", "event", "issue", "title"])).toBe("outside");
    expect(readTrust(["names", "github", "event", "commits", 0, "message"])).toBe("outside");
    expect(readTrust(["names", "github", "head_ref"])).toBe("outside");
    expect(readTrust(["names", "github", "event", "inputs", "id"])).toBe("outside");
    expect(readTrust(["names", "github", "event", "client_payload", "sha"])).toBe("outside");
    expect(readTrust(["names", "github", "event"])).toBe("outside");
    expect(readTrust(["names", "github", "event", "pull_request", "number"])).toBe("trusted");
    expect(readTrust(["names", "github", "sha"])).toBe("trusted");
    expect(readTrust(["names", "github", "ref_name"])).toBe("unknown");
    expect(readTrust(["names", "inputs", "name"])).toBe("unknown");
    expect(readTrust(["names", "steps", "gate", "outputs", "run"])).toBe("unknown");
  });

  test("a read that is not known is a warning, and a function of the event is an error", () => {
    const unknown = fromGitHub(workflow(`      - run: echo \${{ inputs.name }} \${{ steps.a.outputs.b }}\n`)).doc;
    expect(scriptInjections(unknown).map((issue) => issue.level)).toEqual(["warning"]);
    const json = fromGitHub(workflow(`      - run: echo '\${{ toJSON(github.event) }}'\n`)).doc;
    expect(scriptInjections(json).map((issue) => issue.level)).toEqual(["error"]);
  });

  test("a script with a text ${{ that no reader read is an error", () => {
    const doc = fromGitHub(workflow(`      - run: echo hi\n`)).doc;
    const typed = JSON.parse(JSON.stringify(doc).replace('"echo hi"', '"echo ${{ github.head_ref }}"'));
    expect(scriptInjections(typed).map((issue) => [issue.code, issue.level, issue.at])).toEqual([["raw-expression", "error", scriptAt]]);
    expect(scriptInjections(doc)).toEqual([]);
  });

  test("the corpus has no script that reads an unsafe value, and a name with ${{ is no problem", () => {
    const dir = new URL("../corpus/template/", import.meta.url);
    const found = readdirSync(dir).flatMap((file) => scriptInjections(fromGitHub(readFileSync(new URL(file, dir), "utf8")).doc).map((issue) => `${file} ${issue.code}`));
    expect(found).toEqual([]);
  });

  test("a new variable takes no name of env of the job or of the workflow, and no reserved name", () => {
    const doc = fromGitHub(
      `on: issues\nenv:\n  ISSUE_TITLE: w\njobs:\n  a:\n    runs-on: ubuntu-latest\n    env:\n      ISSUE_TITLE_2: j\n    steps:\n      - run: echo \${{ github.event.issue.title }} \${{ github.event.repository.github_x }}\n`,
    ).doc;
    const moved = moveToEnv(doc, scriptAt);
    expect(moved.ok && getIn(moved.doc, scriptAt)).toBe('echo "${ISSUE_TITLE_3}" "${REPOSITORY_GITHUB_X}"');
  });

  test("a typed script reads as the import reads it, thus the check sees its expressions", () => {
    expect(readText("echo hi")).toEqual({ value: "echo hi", problems: [] });
    expect(readText("echo ${{ github.head_ref }}").value).toEqual({ type: "template", value: ["echo ", { type: "ref", value: ["names", "github", "head_ref"] }] });
    const open = readText("echo ${{ github.head_ref");
    expect([open.value, open.problems.length]).toEqual(["echo ${{ github.head_ref", 1]);
    expect(readText("github.head_ref == 'x'", true).value).toEqual({ type: ["ops", "eq"], value: [{ type: "ref", value: ["names", "github", "head_ref"] }, "x"] });
  });

  test("the check finds an untrusted value in a script, also inside a function", () => {
    const doc = fromGitHub(workflow(`      - run: echo "\${{ github.event.issue.title }}" \${{ format('{0}', github.head_ref) }}\n`)).doc;
    const issues = scriptInjections(doc);
    expect(issues.map((issue) => [issue.code, issue.at])).toEqual([["script-injection", scriptAt]]);
    expect(checkGitHub(doc).some((issue) => issue.code === "script-injection" && issue.level === "error")).toBe(true);
  });

  test("a trusted value in a script is no problem", () => {
    const doc = fromGitHub(workflow(`      - run: echo \${{ github.event.issue.number }} \${{ github.sha }}\n`)).doc;
    expect(scriptInjections(doc)).toEqual([]);
  });

  test("the move puts each value in env once, and the script reads the variable", () => {
    const doc = fromGitHub(workflow(`      - run: echo "\${{ github.event.issue.title }}" "\${{ github.event.issue.title }}" \${{ github.sha }}\n        env:\n          TITLE: x\n`)).doc;
    const moved = moveToEnv(doc, scriptAt);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(scriptInjections(moved.doc)).toEqual([]);
    const text = toGitHub(moved.doc);
    expect(text).toContain(`echo "\${ISSUE_TITLE}" "\${ISSUE_TITLE}" \${{ github.sha }}`);
    expect(text).toContain("ISSUE_TITLE: ${{ github.event.issue.title }}");
    expect(text).toContain("TITLE: x");
    expect(fromGitHub(text).issues).toEqual([]);
  });

  test("a script with only untrusted values becomes a plain text", () => {
    const doc = fromGitHub(workflow(`      - run: \${{ github.head_ref }}\n`)).doc;
    const moved = moveToEnv(doc, scriptAt);
    expect(moved.ok && getIn(moved.doc, scriptAt)).toBe('"${HEAD_REF}"');
  });

  test("the form of the variable follows the shell", () => {
    const pwsh = fromGitHub(workflow(`      - run: echo \${{ github.head_ref }}\n`, `    defaults:\n      run:\n        shell: pwsh\n`)).doc;
    const moved = moveToEnv(pwsh, scriptAt);
    expect(moved.ok && getIn(moved.doc, scriptAt)).toBe('echo "${env:HEAD_REF}"');
    const windows = fromGitHub(workflow(`      - run: echo \${{ github.head_ref }}\n`).replace("ubuntu-latest", "windows-latest")).doc;
    const onWindows = moveToEnv(windows, scriptAt);
    expect(onWindows.ok && getIn(onWindows.doc, scriptAt)).toBe('echo "${env:HEAD_REF}"');
  });

  test("the move refuses a shell with no known form and a runner that is an expression", () => {
    const python = fromGitHub(workflow(`      - run: print("\${{ github.head_ref }}")\n        shell: python\n`)).doc;
    expect(moveToEnv(python, scriptAt)).toMatchObject({ ok: false, why: "The move knows no safe form of an environment variable in the shell python." });
    const matrix = fromGitHub(workflow(`      - run: echo \${{ github.head_ref }}\n`).replace("ubuntu-latest", "${{ matrix.os }}")).doc;
    const refused = moveToEnv(matrix, scriptAt);
    expect(refused.ok ? "" : refused.why).toContain("shell");
  });

  test("the script of actions/github-script reads process.env", () => {
    const doc = fromGitHub(workflow(`      - uses: actions/github-script@v7\n        with:\n          script: console.log("\${{ github.event.comment.body }}")\n`)).doc;
    const at = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    expect(scriptInjections(doc).map((issue) => issue.at)).toEqual([at]);
    const moved = moveToEnv(doc, at);
    expect(moved.ok && getIn(moved.doc, at)).toBe('console.log("" + process.env.COMMENT_BODY + "")');
  });

  test("the form follows the quote around the value", () => {
    const sh = fromGitHub(workflow(`      - run: echo 'a \${{ github.head_ref }}' "it's" \${{ github.event.issue.title }}\n`)).doc;
    const moved = moveToEnv(sh, scriptAt);
    expect(moved.ok && getIn(moved.doc, scriptAt)).toBe(`echo 'a '"\${HEAD_REF}"'' "it's" "\${ISSUE_TITLE}"`);
    const js = fromGitHub(workflow(`      - uses: actions/github-script@v7\n        with:\n          script: |\n            const a = \`x \${{ github.head_ref }}\`; const b = \${{ github.event.issue.title }}\n`)).doc;
    const at = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    const movedJs = moveToEnv(js, at);
    expect(movedJs.ok && getIn(movedJs.doc, at)).toBe("const a = `x ${process.env.HEAD_REF}`; const b = process.env.ISSUE_TITLE\n");
    const pwsh = fromGitHub(workflow(`      - run: echo '\${{ github.head_ref }}'\n        shell: pwsh\n`)).doc;
    expect(moveToEnv(pwsh, scriptAt)).toMatchObject({ ok: false, why: "The value is in a quote that does not read variables. Close the quote around the value first." });
    const cmd = fromGitHub(workflow(`      - run: echo \${{ github.head_ref }}\n        shell: cmd\n`)).doc;
    expect(moveToEnv(cmd, scriptAt)).toMatchObject({ ok: false, why: "The move knows no safe form of an environment variable in the shell cmd." });
  });

  test("the move refuses a part that the scanner does not read, and keeps the error", () => {
    const refusals = [
      `      - run: |\n          cat <<EOF\n          \${{ github.head_ref }}\n          EOF\n`,
      `      - run: echo "$(printf '%s' "\${{ github.head_ref }}")"\n`,
      `      - run: echo \`echo \${{ github.head_ref }}\`\n`,
      `      - run: echo $'a \${{ github.head_ref }}'\n`,
    ];
    for (const steps of refusals) {
      const doc = fromGitHub(workflow(steps)).doc;
      const moved = moveToEnv(doc, scriptAt);
      expect(moved.ok ? "" : moved.why).toContain("by hand");
      expect(scriptInjections(doc).map((issue) => issue.code)).toEqual(["script-injection"]);
    }
    const regex = fromGitHub(workflow(`      - uses: actions/github-script@v7\n        with:\n          script: const r = /'/; const t = "\${{ github.head_ref }}"\n`)).doc;
    const at = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    expect(moveToEnv(regex, at)).toMatchObject({ ok: false, why: "The script has a / before the value. It can be a regular expression, which the move does not read. Move the value by hand." });
  });

  test("a quote in a comment opens no quote", () => {
    const sh = fromGitHub(workflow(`      - run: |\n          # it's a test\n          echo \${{ github.head_ref }}\n`)).doc;
    const moved = moveToEnv(sh, scriptAt);
    expect(moved.ok && getIn(moved.doc, scriptAt)).toBe(`# it's a test\necho "\${HEAD_REF}"\n`);
    const js = fromGitHub(workflow(`      - uses: actions/github-script@v7\n        with:\n          script: |\n            // it's a test\n            console.log(\${{ github.head_ref }})\n`)).doc;
    const at = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    const movedJs = moveToEnv(js, at);
    expect(movedJs.ok && getIn(movedJs.doc, at)).toBe("// it's a test\nconsole.log(process.env.HEAD_REF)\n");
  });
});

/** This probe runs each moved script with a hostile value. A value that runs as code makes the file `pwned`. */
const bash = ["C:/Program Files/Git/bin/bash.exe", "/bin/bash", "/usr/bin/bash"].find((path) => existsSync(path));
const PAYLOADS = [`"; touch pwned; echo "`, `'; touch pwned; echo '`, "$(touch pwned)", "`touch pwned`", `\${IFS}touch pwned`, `"); require("fs").writeFileSync("pwned", ""); ("`];

describe.skipIf(bash === undefined)("a moved script reads a hostile value as data", () => {
  const cases: [string, string][] = [
    ["sh", `      - run: echo "a \${{ github.event.issue.title }}" 'b \${{ github.event.issue.title }}' \${{ github.event.issue.title }}\n`],
    ["js", `      - uses: actions/github-script@v7\n        with:\n          script: |\n            console.log("a \${{ github.event.issue.title }}", 'b \${{ github.event.issue.title }}', \`c \${{ github.event.issue.title }}\`, \${{ github.event.issue.title }})\n`],
  ];
  test.each(cases)("%s", (language, steps) => {
    const at = language === "sh" ? scriptAt : ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    const moved = moveToEnv(fromGitHub(workflow(steps)).doc, at);
    if (!moved.ok) throw new Error(moved.why);
    const script = getIn(moved.doc, at) as string;
    const folder = mkdtempSync(join(tmpdir(), "inject-"));
    try {
      for (const payload of PAYLOADS) {
        const env = { ...process.env, ISSUE_TITLE: payload };
        const run = language === "sh" ? spawnSync(bash as string, ["-c", script], { cwd: folder, env, encoding: "utf8" }) : spawnSync(process.execPath, ["-e", script], { cwd: folder, env, encoding: "utf8" });
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toContain(payload);
        expect(existsSync(join(folder, "pwned"))).toBe(false);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("more places that run text", () => {
  const codes = (yaml: string): [string, string][] => scriptInjections(fromGitHub(yaml).doc).map((issue) => [issue.code, issue.level]);

  test("a code input of a known action is a script, and an action with no safe form refuses the move", () => {
    expect(codes(workflow(`      - uses: azure/cli@v2\n        with:\n          inlineScript: echo \${{ github.event.issue.title }}\n`))).toEqual([["script-injection", "error"]]);
    const ssh = fromGitHub(workflow(`      - uses: appleboy/ssh-action@v1\n        with:\n          script: echo \${{ github.event.issue.title }}\n`)).doc;
    const at = ["value", "jobs", "a", "value", "steps", 0, "value", "do", "value", "with", "script"];
    expect(scriptInjections(ssh).map((issue) => issue.at)).toEqual([at]);
    expect(moveToEnv(ssh, at)).toMatchObject({ ok: false, why: "The script runs on a remote host, which does not get the env of the step. Move the value by hand." });
    expect(codes(workflow(`      - uses: azure/cli@v2\n        with:\n          azcliversion: \${{ github.event.issue.title }}\n`))).toEqual([]);
  });

  test("a write of an outside value to GITHUB_ENV is an error, also through a variable of the env", () => {
    expect(codes(workflow(`      - run: echo "TITLE=\${{ github.event.issue.title }}" >> "$GITHUB_ENV"\n`))).toEqual([
      ["script-injection", "error"],
      ["runner-file-injection", "error"],
    ]);
    const viaEnv = workflow(`      - run: echo "TITLE=$TITLE" >> "$GITHUB_OUTPUT"\n        env:\n          TITLE: \${{ github.event.issue.title }}\n`);
    expect(codes(viaEnv)).toEqual([["runner-file-injection", "error"]]);
    expect(scriptInjections(fromGitHub(viaEnv).doc)[0]?.message).toContain("(through TITLE)");
    const jobEnv = workflow(`      - run: echo "NAME=\${NAME}" >> $GITHUB_ENV\n`, `    env:\n      NAME: \${{ inputs.name }}\n`);
    expect(codes(jobEnv)).toEqual([]);
  });

  test("a write of a trusted or a not known value, or an unsafe value on another line, is no problem", () => {
    expect(codes(workflow(`      - run: echo "SHA=\${{ github.sha }}" >> "$GITHUB_ENV"\n`))).toEqual([]);
    expect(codes(workflow(`      - run: |\n          echo "$TITLE"\n          echo "DONE=1" >> "$GITHUB_ENV"\n        env:\n          TITLE: \${{ github.event.issue.title }}\n`))).toEqual([]);
  });

  test("a checkout of the head in a workflow with the secrets of the repository is an error", () => {
    const target = (ref: string, on = "pull_request_target"): string =>
      `on: ${on}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${ref}\n      - run: npm test\n`;
    expect(codes(target("${{ github.event.pull_request.head.sha }}"))).toEqual([["untrusted-checkout", "error"]]);
    expect(codes(target("refs/pull/${{ github.event.number }}/merge"))).toEqual([["untrusted-checkout", "error"]]);
    expect(codes(target("${{ github.event.workflow_run.head_branch }}", "workflow_run"))).toEqual([["untrusted-checkout", "error"]]);
    expect(codes(target("${{ github.event.pull_request.head.sha }}", "pull_request"))).toEqual([]);
    expect(codes(target("main"))).toEqual([]);
  });
});
