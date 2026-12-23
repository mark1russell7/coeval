/**
 * A sample workflow: a build on two versions of a runtime, then a release with a secret. The tests and the site use it.
 */
export const SAMPLE_WORKFLOW = {
  type: "workflow",
  value: {
    name: "Build and release",
    summary: "It builds the package on two versions, and it releases it when a person asks.",
    workspace: "technical",
    triggers: [
      { type: ["trigger", "event"], value: { id: "push", event: "push", inputs: { release: false } } },
      { type: ["trigger", "manual"], value: { id: "release", summary: "Release now" } },
    ],
    inputs: {
      channel: { type: "choice", options: ["latest", "next"], default: "latest", description: "The channel of the release." },
      release: { type: "boolean", default: true, description: "Release after the build. A push gives false." },
    },
    secrets: { REGISTRY_TOKEN: { description: "The token of the registry.", required: true } },
    jobs: {
      build: {
        type: "job",
        value: {
          name: "Build",
          matrix: { type: "matrix", value: { axes: { version: { type: "list", value: [20, 22] } } } },
          steps: [
            { type: "step", value: { id: "source", name: "Get the source", do: { type: ["procedure", "git", "clone"], value: { branch: "main" } } } },
            {
              type: "step",
              value: {
                id: "test",
                name: "Test",
                do: { type: ["procedure", "pnpm", "test"], value: { cwd: { type: "ref", value: ["names", "steps", "source", "folder"] }, version: { type: "ref", value: ["names", "matrix", "version"] } } },
              },
            },
          ],
          outputs: { folder: { type: "ref", value: ["names", "steps", "source", "folder"] } },
        },
      },
      release: {
        type: "job",
        value: {
          name: "Release",
          needs: ["build"],
          if: { type: "ref", value: ["names", "inputs", "release"] },
          steps: [
            {
              type: "step",
              value: {
                id: "publish",
                name: "Publish",
                do: {
                  type: ["procedure", "npm", "publish"],
                  value: {
                    cwd: { type: "ref", value: ["names", "needs", "build", "outputs", "folder"] },
                    tag: { type: "ref", value: ["names", "inputs", "channel"] },
                    token: { type: "secret", value: "REGISTRY_TOKEN" },
                    note: { type: "template", value: ["Release on the channel ", { type: "ref", value: ["names", "inputs", "channel"] }] },
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
} as const;
