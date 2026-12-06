// The sample manifest of the public site. Do not edit the entries by hand.
//
// The entries are 7 procedures of the manifest that the client packages publish at
// https://mark1russell7.github.io/client/data/procedures.manifest.json,
// at the commit a1df8b5 (manifest hash 61638d4ef2d0). Each entry keeps only the fields that the catalog reads:
// path, key, description, tags, effects, input, package, host.
//
// To update the sample, take the same entries from the manifest of a new commit, keep the same fields, and change the
// commit and the hash in this file and in SAMPLE_MANIFEST_SOURCE.
import { MANIFEST_FORMAT } from "@mark1russell7/workflow";

/** The shape of the sample manifest: its format, its hash and its procedures. */
export interface SampleManifest {
  readonly format: string;
  readonly hash: string;
  readonly procedures: readonly Readonly<Record<string, unknown>>[];
}

/** The source of the sample: the address of the manifest, its commit and its hash. */
export const SAMPLE_MANIFEST_SOURCE: { readonly url: string; readonly commit: string; readonly hash: string } = {
  url: "https://mark1russell7.github.io/client/data/procedures.manifest.json",
  commit: "a1df8b5af72aae786c818b709f66b91287f11a08",
  hash: "61638d4ef2d0573c",
};

/** A sample manifest for the public site: real entries of the client packages. A host gives its live manifest with the procedure `procedure.manifest`. */
export const SAMPLE_MANIFEST: SampleManifest = {
  format: MANIFEST_FORMAT,
  hash: SAMPLE_MANIFEST_SOURCE.hash,
  procedures: [
    {
      "path": [
        "git",
        "clone"
      ],
      "key": "git.clone",
      "description": "Clone repository",
      "effects": {
        "reads": [
          "fs",
          "network"
        ],
        "writes": [
          "fs"
        ],
        "destructive": false,
        "idempotent": true
      },
      "input": {
        "type": "object",
        "properties": {
          "url": {
            "type": "string",
            "description": "Repository URL"
          },
          "dest": {
            "description": "Destination directory (default: derived from URL)",
            "type": "string"
          },
          "branch": {
            "description": "Branch to clone (default: default branch)",
            "type": "string"
          },
          "depth": {
            "description": "Create shallow clone with depth (default: full clone)",
            "type": "number"
          },
          "cwd": {
            "description": "Working directory",
            "type": "string"
          }
        },
        "required": [
          "url"
        ]
      },
      "package": "@procedures/git",
      "host": "mark"
    },
    {
      "path": [
        "git",
        "status"
      ],
      "key": "git.status",
      "description": "Get git status",
      "effects": {
        "reads": [
          "fs"
        ],
        "writes": []
      },
      "input": {
        "type": "object",
        "properties": {
          "cwd": {
            "description": "Working directory (default: process.cwd())",
            "type": "string"
          },
          "short": {
            "default": false,
            "description": "Show short format (default: false)",
            "type": "boolean"
          },
          "paths": {
            "description": "Only the files of these pathspecs (git status -- <paths>)",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "untrackedFiles": {
            "description": "The untracked files (--untracked-files): \"no\", \"normal\" (a new folder is one entry) or \"all\" (each file)",
            "type": "string",
            "enum": [
              "no",
              "normal",
              "all"
            ]
          }
        }
      },
      "package": "@procedures/git",
      "host": "mark"
    },
    {
      "path": [
        "git",
        "commit"
      ],
      "key": "git.commit",
      "description": "Create commit",
      "effects": {
        "reads": [
          "fs"
        ],
        "writes": [
          "fs",
          "process"
        ]
      },
      "input": {
        "type": "object",
        "properties": {
          "message": {
            "type": "string",
            "description": "Commit message"
          },
          "all": {
            "default": false,
            "description": "Automatically stage modified files (default: false)",
            "type": "boolean"
          },
          "amend": {
            "default": false,
            "description": "Amend the last commit (default: false)",
            "type": "boolean"
          },
          "paths": {
            "description": "Commit only these pathspecs, as they are in the working tree (git commit -- <paths>). Other staged changes stay staged",
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "cwd": {
            "description": "Working directory",
            "type": "string"
          }
        },
        "required": [
          "message"
        ]
      },
      "package": "@procedures/git",
      "host": "mark"
    },
    {
      "path": [
        "json",
        "query"
      ],
      "key": "json.query",
      "description": "Find the values at a JSON Pointer or a path in a JSON value",
      "effects": {
        "reads": [],
        "writes": []
      },
      "input": {
        "type": "object",
        "properties": {
          "value": {
            "description": "The JSON value to search"
          },
          "pointer": {
            "description": "A JSON Pointer (RFC 6901), for example /items/0/name. Give pointer or path",
            "type": "string"
          },
          "path": {
            "description": "A path query, for example items[*].name or $..id. Give pointer or path",
            "type": "string"
          }
        },
        "required": [
          "value"
        ]
      },
      "package": "@procedures/json",
      "host": "mark"
    },
    {
      "path": [
        "json",
        "validate"
      ],
      "key": "json.validate",
      "description": "Examine a JSON value against a JSON Schema",
      "effects": {
        "reads": [],
        "writes": []
      },
      "input": {
        "type": "object",
        "properties": {
          "value": {
            "description": "The JSON value to examine"
          },
          "schema": {
            "description": "The JSON Schema: an object or a boolean"
          }
        },
        "required": [
          "value",
          "schema"
        ]
      },
      "package": "@procedures/json",
      "host": "mark"
    },
    {
      "path": [
        "notify",
        "send"
      ],
      "key": "notify.send",
      "description": "Send a push notification through ntfy",
      "effects": {
        "reads": [],
        "writes": [
          "network"
        ],
        "destructive": false
      },
      "input": {
        "type": "object",
        "properties": {
          "topic": {
            "type": "string",
            "pattern": "^[A-Za-z0-9_-]{1,64}$",
            "description": "The ntfy topic. On the public server, anyone who knows the topic can read it: use a long random name."
          },
          "title": {
            "type": "string",
            "minLength": 1,
            "maxLength": 250,
            "description": "The title of the notification"
          },
          "message": {
            "type": "string",
            "maxLength": 4096,
            "description": "The text of the notification. Do not send private content to a public server."
          },
          "priority": {
            "default": "default",
            "description": "The priority (default: default)",
            "type": "string",
            "enum": [
              "min",
              "low",
              "default",
              "high",
              "max"
            ]
          },
          "tags": {
            "description": "Tags; ntfy shows a known tag (warning, check) as an emoji",
            "maxItems": 10,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1
            }
          },
          "click": {
            "description": "The address that a tap on the notification opens",
            "type": "string",
            "format": "uri"
          },
          "server": {
            "description": "Another ntfy server (default: https://ntfy.sh)",
            "type": "string",
            "format": "uri"
          },
          "tokenEnv": {
            "description": "The name of the environment variable with the access token of a protected topic: NTFY_ or NOTIFY_ and more. The token is never an input.",
            "type": "string",
            "pattern": "^(?:NTFY|NOTIFY)_[A-Za-z0-9_]+$"
          },
          "timeoutMs": {
            "default": 20000,
            "description": "The time limit, in milliseconds (default: 20000)",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 120000
          }
        },
        "required": [
          "topic",
          "title",
          "message"
        ]
      },
      "package": "@procedures/notify",
      "host": "mark"
    },
    {
      "path": [
        "llm",
        "complete"
      ],
      "key": "llm.complete",
      "description": "Send a prompt to a language model and give the text and the usage. The model can use tools and procedures",
      "tags": [
        "llm",
        "anthropic",
        "tools"
      ],
      "effects": {
        "reads": [
          "network"
        ],
        "writes": [
          "network"
        ],
        "destructive": false,
        "idempotent": false
      },
      "input": {
        "type": "object",
        "properties": {
          "prompt": {
            "type": "string",
            "minLength": 1,
            "maxLength": 4000000,
            "description": "The text of the user"
          },
          "system": {
            "description": "The system text: the instructions to the model",
            "type": "string",
            "maxLength": 4000000
          },
          "model": {
            "description": "The model (default: the model of the module, claude-sonnet-5-5)",
            "type": "string",
            "minLength": 1,
            "maxLength": 200,
            "pattern": "^[A-Za-z0-9][A-Za-z0-9._:@/-]*$"
          },
          "maxTokens": {
            "description": "The most tokens of the output, with the thinking (default 16000)",
            "type": "integer",
            "minimum": 1,
            "maximum": 64000
          },
          "temperature": {
            "description": "The temperature, 0 to 1. Some models accept only the default",
            "type": "number",
            "minimum": 0,
            "maximum": 1
          },
          "effort": {
            "description": "The effort of the model (default: the default of the model)",
            "type": "string",
            "enum": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ]
          },
          "timeoutMs": {
            "description": "The time limit of each request, in milliseconds (default 600000)",
            "type": "integer",
            "exclusiveMinimum": 0,
            "maximum": 3600000
          },
          "fallback": {
            "description": "True: the API runs a declined request again on its fallback model (default: the option of the module, true)",
            "type": "boolean"
          },
          "tools": {
            "description": "The tools that the model can use. The output gives each tool_use block",
            "maxItems": 128,
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "name": {
                  "type": "string",
                  "pattern": "^[a-zA-Z0-9_-]{1,128}$",
                  "description": "The name of the tool"
                },
                "description": {
                  "description": "What the tool does and when the model uses it",
                  "type": "string",
                  "maxLength": 100000
                },
                "inputSchema": {
                  "type": "object",
                  "propertyNames": {
                    "type": "string"
                  },
                  "additionalProperties": {},
                  "description": "The JSON Schema of the input of the tool, with type object"
                },
                "strict": {
                  "description": "True: the API makes each input agree with the schema (strict tool use)",
                  "type": "boolean"
                }
              },
              "required": [
                "name",
                "inputSchema"
              ]
            }
          },
          "toolChoice": {
            "oneOf": [
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "auto"
                  },
                  "disableParallelToolUse": {
                    "description": "True: the model uses at most one tool in an answer",
                    "type": "boolean"
                  }
                },
                "required": [
                  "type"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "any"
                  },
                  "disableParallelToolUse": {
                    "description": "True: the model uses at most one tool in an answer",
                    "type": "boolean"
                  }
                },
                "required": [
                  "type"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "tool"
                  },
                  "name": {
                    "type": "string",
                    "pattern": "^[a-zA-Z0-9_-]{1,128}$",
                    "description": "The tool that the model uses"
                  },
                  "disableParallelToolUse": {
                    "description": "True: the model uses at most one tool in an answer",
                    "type": "boolean"
                  }
                },
                "required": [
                  "type",
                  "name"
                ]
              },
              {
                "type": "object",
                "properties": {
                  "type": {
                    "type": "string",
                    "const": "none"
                  }
                },
                "required": [
                  "type"
                ]
              }
            ],
            "description": "How the model uses the tools: auto (default), any, tool or none. Some models refuse any and tool"
          },
          "retries": {
            "description": "The new tries after a retryable error (429, 529, 5xx, a connection error), 0 to 10 (default: the option of the module, 2)",
            "type": "integer",
            "minimum": 0,
            "maximum": 10
          },
          "procedures": {
            "description": "The procedures that the model can use as tools: the procedure calls them and sends the results back",
            "maxItems": 64,
            "type": "array",
            "items": {
              "type": "string",
              "pattern": "^[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*$"
            }
          },
          "maxRounds": {
            "description": "The most requests to the model in one call, 1 to 64 (default 8)",
            "type": "integer",
            "minimum": 1,
            "maximum": 64
          }
        },
        "required": [
          "prompt"
        ]
      },
      "package": "@procedures/llm",
      "host": "mark"
    }
  ],
};
