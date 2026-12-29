# @mark1russell7/coeval

The kernel of coeval: a base for declarative languages. A program is a JSON document in an envelope, `{ type, value }`. The kind of the document names its evaluator, and a ladder finds it. A language evaluates through this kernel and keeps only what is its own.

```sh
npm install @mark1russell7/coeval
```

## A formula language in a few lines

```ts
import { context, formulaMachine, prepare } from "@mark1russell7/coeval";

const machine = formulaMachine({ ops: { add: (a: number, b: number) => a + b } });
const doc = { type: ["ops", "add"], value: [{ type: "ref", value: ["names", "x"] }, 1] };

const plan = prepare(machine, doc); // the ladder, the kinds and the parts, one time
plan.evaluate(context({ names: { x: 2 } })); // { ok: true, value: 3 }
```

A plan evaluates many times without a trace. `evaluate(machine, doc)` gives the same result with a full trace, for a debugger or an explanation.

## What the kernel holds

| Part | Exports | What it does |
| --- | --- | --- |
| Documents | `isEnvelope`, `stored`, `typePath`, `docEquals` | The envelope, the keys of a store beside it, and the equality of documents. A host value, for example a date, is equal only to itself |
| Parts | `partsOf`, `splitParts` | The kind and the parts of one document, with the declared type for a bare value. The plan, the reference and the static kit use it |
| World | `lookupKind`, `Kind`, `Namespace`, `PartShape`, `ScopeRule`, `CapsRule`, `VerbEffects`, `effectsOfVerb` | The kinds, with their contracts: the shape of the parts, the type of the data, the kinds that a position permits, the names that a kind binds, the capabilities that it gives its parts, and its effects for each verb. A namespace can have a fallback kind |
| Languages | `defineLanguage`, `compose`, `Language`, `LanguageDefinition`, `LanguageCode` | One language as one frozen value, with a name, a version, a data half and a code half. `compose` checks what each language needs and merges them. |
| Merges | `mergeWorlds`, `mergeMachines`, `MergeError`, `VerbEntries`, `restrictWorld`, `restrictMachine` | The one merge of worlds and machines. Equal entries merge, and namespaces merge key by key. Each other clash is a conflict, unless the later part names its path in `replaces`. A restriction removes entries and their code. [`docs/COMPOSITION.md`](https://github.com/mark1russell7/coeval/blob/main/docs/COMPOSITION.md) shows each mode of composition |
| Ladder | `ask` | The evaluator of a verb: the own entry, then the kind, then the default. Each verb has this ladder, also `deref` and `step` |
| References | `resolve`, `HostThing`, `Navigator` | A path from a root of the context: `self`, `names`, `world`, `event` or `caps`. A step document can have computed parts, and a walker can give the code of its failure. The optional `has` of a host thing, of a `deref` code and of a walker input tells a field that holds `undefined` from a missing field |
| Plans | `prepare`, `planner`, `evaluate`, `run`, `PrepareOptions`, `EvalOptions`, `EvaluateOptions`, `RunOptions`, `PlanRunOptions` | A document compiles one time into code. An evaluator is a function or a compiler. The option `perform` of `evaluate` and `plan.evaluate` is a mock: it answers each effect at once. The option `verb` of `prepare`, `evaluate` and `run` asks the ladder for another verb than `eval`, for example `format` |
| The run side | `run`, `Runner`, `Perform`, `Effect`, `permits`, `narrow`, `partCaps` | Effects in order, parts at the same time, capabilities that only narrow, and an abort. The kernel narrows the capabilities of each part by the contract of its kind. Each effect has a stable `address` and its `outcome` |
| Record and replay | `recorder`, `replayer`, `encodeLog`, `decodeLog`, `ReplayLog`, `ReplayEntry`, `ReplaySettle`, `ReplayOptions`, `ReplayLogJson`, `ReplayEntryJson`, `ReplayResultJson`, `ReplayErrorJson`, `ReplayExceptionJson`, `ReplayPartJson`, `ReplayPartsJson`, `Journal`, `JOURNAL` | A recorder logs each effect of a run with its address and its outcome, and the order of the waits. A replayer answers each effect from the log for each run, and a different request gives `#REPLAY!`. `encodeLog` writes a log as JSON for a golden file |
| Errors | `Result`, `EvalError`, `Failure`, `failures` | An error value has a code, a reason, a place and a cause. An evaluation does not throw |
| The static kit | `walk`, `refsOf`, `mapRefs`, `mapDocs`, `check`, `CheckOptions`, `checkWorld`, `WorldIssue`, `WorldOptions` | The documents of a document in linear time, its free references, and its problems before a run, each with its place and its JSON path. A check narrows the capabilities as a run does, and it asks the hook `permits` of the machine. The hook `known` of a machine names the unknown operations. The option `verb` of `check` checks the evaluators and the declared effects of another verb. The option `types` also checks the value types. The option `run` finds a runner that can wait under a parent that cannot wait. `checkWorld` finds each kind without an evaluator for a verb of the language, before a document exists. Its option `types` also finds each bad value type of the machine |
| The steps of a language | `stepLadder`, `stepOf`, `checkStep`, `isStep`, `stepRank`, `StepLadder`, `StepWalk`, `StepNeed`, `StepReason`, `StepRefusal`, `StepKey` | A ladder of steps as data: each construct of a language needs a step. `stepOf` gives the lowest step of a document with the first node that needs it. `checkStep` refuses a document above the highest step of the host, and the refusal names the needed step (D116) |
| The effects | `effectsOf`, `checkLatent`, `checkProcedure`, `EffectsOptions`, `ProcedureOptions` | The effects of a document that can reach the host: the declared effects, without the effects that a mask or a rule `only` removes. A host can grant exactly these capabilities. `checkLatent` compares the latent effects that a procedure declares with its body (D27). `checkProcedure` also compares the types of its input and of its result (D340) |
| The order of steps | `stepsOf`, `dataEdges`, `effectEdges`, `isAllowedOrder`, `layers`, `stepsCommute`, `effectsCommute`, `effectConflicts`, `CommuteRule`, `EffectUse`, `EffectConflict` | The steps of a document as a graph. The field `commutes` of a contract declares which effects commute, thus such steps can change places. `effectConflicts` finds the parts that run at the same time and whose effects do not commute (D298) |
| The static facts | `factsOf`, `DocFacts`, `StaticRead`, `FactsOptions`, `KindFacts`, `LazyRule` | The reads of a document with a mark for each read under a lazy part, its side, its effects and the marks `pure` and `volatile`. The contracts and the hook `facts` of a machine declare them (D24). The option `verb` names the verb |
| Trees | `STD_WORLD` (`panel`, `box`), `nearestWalker`, `treeNodeEvaluator` | The decorated tree: each field of a node is an attribute that evaluates on demand, one time in an evaluation. A sibling is a path through the parent, and a cycle gives `#CYCLE!` with its chain. A cycle of `circular` attributes evaluates to a fixed point. A host can keep the memo cells of the attributes between evaluations, by the key of each node in its scope |
| The formula kit | `formulaMachine`, `FormulaProfile`, `formulaKnown`, `formulaFacts`, `STD_OPS` | The shared constructs `lit`, `ref`, `record`, `list`, `let`, `fn`, `call`, `if`, `and`, `or`, and the namespaces `ops` and `ext`. A profile gives the rules of a language, for example how the errors of two parts combine. A language extends the kit through the merge. An address gives a thing, not its value |
| The codec of values | `encodeValue`, `decodeValue`, `decodeDomain`, `DomainCodec`, `STD_EXT` | A host value as one term document. JSON stays as it is. `ext.number`, `ext.undefined` and `ext.domain` hold the other values. A domain gives its codec (D40) |
| The syntax kit | `parse`, `print`, `syntaxFormat`, `checkSyntax`, `SyntaxProfile`, `SyntaxOperator`, `SyntaxIssue`, `SyntaxFinding`, `MAX_SYNTAX_ISSUES`, `STD_SYNTAX`, `WORLD_SYNTAX` | One parser and one printer for the text of a language. A profile gives the operators, the literals, the references and the calls. `parse` gives a document, or each issue of the text with its span (D138), and `print` gives text that `parse` reads back (D41). `WORLD_SYNTAX` is the profile of `STD_WORLD` (D64) |
| Stepper | `stepper`, `stepperStart`, `stepperNext`, `encodeConfiguration`, `decodeConfiguration`, `Configuration`, `Frame`, `StepperOptions` | A third tier: an evaluation with an explicit stack. It reads the lookup, the split and the paths itself. One step is a pure function. The codec gives the JSON form of a configuration. |
| One meaning | `agree`, `reference`, `formulaDefinitions`, `STD_DEFINITIONS`, `generate`, `TierInput` | A reference interpreter that compiles nothing, and `agree`, which compares a plan with it and with the second tier of a language. Each tier gets the mock `perform` and the `verb` of `agree`. `generate` builds random documents from the kind contracts. `agreeRun` compares runs, and the free reads of the plan and of the reference run. The option `reads` of `reference` and `referenceRun` records the reads of the reference (D67) |
| Conformance | `conforms`, `ConformOptions`, `Finding`, `Obligation`, `ConformProbe` | The obligations of host code, examined for one evaluator, runner, walker or `deref` with probe parts and a probe runtime. Each finding names the obligation, the reason and a probe that shows it (D36) |
| The laws of a codec | `codecLaws`, `CodecLawsOptions`, `CodecFinding`, `CodecLaw`, `CodecProbe` | The laws of the codec of one domain, examined for sample members and edge values: `encode` gives JSON and one document, and `decode` gives the member again (D130) |
| Early cutoff | `sameResult` | A safe equality of two results for a schedule. Plain JSON compares by structure, and each other object only as itself. Two errors need the same code, reason and place |
| Reads | `verifyReads`, `printReads`, `Read`, `ReadsCheck`, `VerifyOptions`, `PrintOptions`, `ReadPrints` | The option `reads` of an evaluation records each path that it resolves, with what the path reached. `verifyReads` resolves each free read again in a new context, and it tells if the old result stays valid (D26). The prints of `printReads` find a value that changed in place (D112) |
| Durability | `durable`, `Durable`, `DurableOptions`, `DurableCounts`, `Epochs` | A cache of plans, facts and results with one epoch for the structure and one for the data. A change of data compiles nothing. A pure document verifies its reads, and another document evaluates again (D30) |
| Schedules | `schedule`, `Schedule`, `ScheduleOptions`, `ScheduleCounts`, `NodeRunOptions`, `edgesOf`, `NodeEdge`, `NodeInfo`, `checkCycles`, `CycleIssue` | A graph of named nodes under the root `world`: the edges from the static reads, the side of each node, and an evaluation on demand through `durable`. Each node of a cycle gives `#CYCLE!`, and a node on the run side is a sink (D31). A demand of the host first demands the nodes of its eager edges, deepest first, thus a long chain gives no `#DEPTH!` (D33). `checkCycles` gives the certain cycles as issues before a run (D131). With the option `dataEdges`, the graph also has an edge for each reference in the data of the host and in a literal, thus a cycle through data shows before a run (D289) |
| The analysis of a graph | `components`, `heights`, `nodeLayers`, `necessary`, `cycles`, `NodeGraph`, `GraphNode`, `GraphEdge`, `GraphCycle`, `GraphOptions` | The strongly connected components, the heights of a push schedule, the layers of independent nodes, the nodes that an observer needs, and the certain and the possible cycles. Each function has its own stack, thus a chain of 100000 nodes does not overflow. The graph of a schedule is such a graph (D33) |
| Modules of domains | `domainModule`, `domainContentId`, `DomainDefinition` | The source of a module of one domain, written from its definition as data. The module carries a content id, thus two installed copies of it merge (D401) |
| Types | `ValueType`, `Domain`, `fits`, `member`, `typeIssues`, `join`, `typeText`, `STD_DOMAINS`, `extendDomain`, `DomainExtension` | Value types as JSON terms, for the checks of types. A language adds its base types as domains of its machine, each with a membership test, parents and the types of its steps. `unknown` fits each type, and each type fits it. `join` gives one type for two types, and `typeText` gives the text of a type. `extendDomain` adds parents or steps to a domain of another language through the merge |
| The check of types | `typeCheck`, `Typing`, `Typed`, `TypeRule`, `TypeInput`, `PartType`, `TypeProblem`, `Declared`, `Signature` | A check that synthesizes the type of each document and checks it against the type that its position needs. The type rule of an evaluator or a runner, the signatures of a formula profile, and `input`, `result` and `expect` of a contract give the types. A wrong type gives the static issue `#TYPE!`, and an evaluation does not change |
| The types of the roots | `RootTypes`, `PathTypes`, `CAPS_TYPE`, `typeFromSchema`, `typeFromSamples`, `TypeReading`, `SampleOptions` | The host gives the types of its names and of the roots in the option `rootTypes`. A reference then gets the type that its path reaches, and a missing field of a closed record gives `#TYPE!`. A host makes such a type from a JSON Schema or from sample values. For a large store, the type of `world` is a function that gives the types of paths on demand (D286). In a node of the tree, a formula knows the types of the other parts of the node (D287) |

Each rule has an ID in [`docs/SPEC.md`](https://github.com/mark1russell7/coeval/blob/main/docs/SPEC.md), and each ID has a test. [The site](https://mark1russell7.github.io/coeval/) explains each idea with a live diagram.

## Give your language a text syntax

A language with a text form writes a `SyntaxProfile`, not a parser. The profile is data: an operator table, literal rules, reference syntax and call syntax.

```ts
import { type SyntaxProfile, formulaMachine, mergeMachines, parse, print, syntaxFormat } from "@mark1russell7/coeval";

const algebra: SyntaxProfile = {
  operators: [
    { symbol: "+", fixity: "infix", prec: 1, kind: "ops.add" },
    { symbol: "*", fixity: "infix", prec: 2, kind: "ops.mul" },
    { symbol: "-", fixity: "prefix", prec: 3, kind: "ops.neg" },
  ],
  literals: { strings: false, words: {} },
  refs: { bare: "world", roots: [], fields: false },
  calls: { ops: ["min", "max", "floor"] },
};

const parsed = parse(algebra, "min(gap, 2) * 3"); // { ok: true, doc: { type: ["ops", "mul"], value: [...] } }
if (parsed.ok) print(algebra, parsed.doc); // { ok: true, value: "min(gap, 2) * 3" }
const machine = mergeMachines(formulaMachine(profile), syntaxFormat(algebra)); // the verb format
```

- A larger `prec` binds more tightly. `assoc` is `left` (the default), `right`, `none` or `flat`. A `flat` chain gives one document with each term.
- `kind` is the type of the document, with dots between the keys. A call `name(args)` applies `ops.name`, and a call form in `calls.forms` makes a construct.
- `header.bind` is the symbol of a header name, for example `=` in `total = 2 + 3`. A form name can have dots, for example `math.product`.
- `args` of a form tells how its arguments make the value. `named` reads `panel(width: 300)` as a record, and `literal` reads `text("big")` as data.
- A form `literal` of the kind `ext.domain` with the field `domain` is the text of a domain value, for example `date("2026-01-02")`. The codec of the machine reads the data at evaluation.
- A step in parentheses after a dot is a document, for example `self.parent.(nearest(type: "panel")).width`.
- `constructs` names the kinds of four text forms: `{a: 1}`, `let {a: 1} in a`, `(x) => x` and `(f)(1)`. `STD_SYNTAX` sets all four. Each text was an issue before, thus no name becomes reserved.
- `literals.envelopes` names the kinds of the data envelopes, and `wrap` of a form names the arguments that take a document. A literal there gets its envelope, thus `list(1)` is `list(number(1))`.
- A bare name is a path from `refs.bare`. A name in `refs.roots` starts a path. `refs.patterns` add other references, for example `A1`, with `read` and `write`.
- An issue of `parse` has `offset`, `length` and `message`. Show it at its span in an editor.
- Test your profile with a round trip: `parse(print(doc))` gives `normalForm(profile, doc)`, the one document for the text. `STD_SYNTAX` is the standard profile of the formula kit.
- Start `checkSyntax(profile)` before you use a new profile. Each finding has a `code`, a `place` in the profile and a `reason` (D140).
- `STD_OPS` gives the operations of `STD_SYNTAX`, and `floor`, `concat`, `text` and `coalesce`. Thus `formulaMachine(STD_OPS)` evaluates each text of `STD_SYNTAX`. Does your language need more operations? Spread each table of `STD_OPS` into your profile (D219).
- `WORLD_SYNTAX` is the profile of `STD_WORLD`, for example `seq(a = 1 + 2, log(a))`. Is your world the standard world with more kinds? Spread `WORLD_SYNTAX` and add your forms to `calls.forms`.

## Check the code of a language

`conforms` examines the code of an evaluator, a runner, a walker or a `deref` against the obligations of host code, C1 to C8 of [`docs/SEMANTICS.md`](https://github.com/mark1russell7/coeval/blob/main/docs/SEMANTICS.md). Start it in a test for each name of your machine. An empty list means that the code conforms.

```ts
import { conforms, formulaDefinitions } from "@mark1russell7/coeval";

for (const name of Object.keys(machine.evaluators)) {
  expect(conforms(machine, name, { definitions: formulaDefinitions(profile) })).toEqual([]);
}
```

- The kinds of the world that name the code give the probe documents. The evaluators `formula.op` and `formula.ext` also take each name in the tables of their profile. For other code under a namespace, give the types in the option `types`.
- The option `values` adds values for a type, for example data that the contract does not describe.
- The option `definitions` gives the code for the reference. Then `conforms` also compares the compiled code with it.
- Each finding has a `probe`: the document, the result of each part, the waits and the capabilities. The probe shows one case that breaks the obligation.
- A runner that uses `all` runs in up to six orders of its waits. A result that changes with the order is a finding of the check `parallel`. Its reason names the two orders and the two results.
- A walker gets the checks `result`, `local`, `ladder`, `hops`, `typed` and `C4`. The option `things` adds things before the step. The code of a `deref` gets `result`, `local` and `has`.
- The checks `typed` and `result` also call the functions of a formula profile. An operation keeps its signatures, and an extension keeps its entry in `extTypes`.
- A parameter of a signature with no member gives the finding `samples`. Give a member in the option `results`, or in the list `samples` of its domain.

`codecLaws` examines the codec of one domain. Start it in a test for each domain with a codec. An empty list means that each member keeps each law.

```ts
import { codecLaws } from "@mark1russell7/coeval";

const sameDate = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : undefined);
expect(codecLaws(machine, "date", { samples: [new Date(0)], equal: sameDate })).toEqual([]);
```

- The function tests the given samples, edge values and the lists of the domains, for example `NaN`, `-0` and empty containers. A value outside the domain gets no test.
- The laws are `samples`, `encode`, `json`, `stable`, `decode` and `roundtrip`. Each finding has a `probe`: the domain, the member and its data.
- Does a member hold an object? Give the rule `equal`, because `sameValue` compares an object only with itself.

## Domains that two installed copies share

A package manager can install two copies of one language. Each copy has its own function objects, so the merge needs a content id to know that the two domains are one. `domainModule` writes the module of a domain from its definition, and the module carries the id.

```ts
import { domainModule } from "@mark1russell7/coeval";

const text = domainModule({
  name: "hex",
  summary: "A color as a text, for example #00ff00.",
  is: '(value) => typeof value === "string" && /^#[0-9a-f]{6}$/.test(value)',
  under: ["text"],
  samples: ["#00ff00"],
});
// Write the text to a file. The module exports `name` and `domain`.
```

- Two copies with one id merge. Two different ids under one name are a conflict, and its reason names both ids.
- Each source is one expression that gives a function. It reads only the globals of each host, because the id covers only its text.
- The module runs the sources as code. Use only a definition from an author that you trust.

## Layers: a core and its add-ons

The entry `@mark1russell7/coeval/layers` is for a library with one core and many add-ons. It imports nothing.

- The core has one JSON document. Each add-on has one layer in the field `layers`, under the name of its format.
- The core keeps each layer, and it does not read one. Thus the add-ons do not know each other.
- An add-on gives `schema`, `parse` and `check`. A core can extend the type `AddOn` with more functions.

```ts
import { type AddOn, checkLayers, readLayer } from "@mark1russell7/coeval/layers";

interface Core { readonly ids: readonly string[] }
interface Cost { readonly prices: Readonly<Record<string, number>> }

const cost: AddOn<Cost, Core> = {
  schema: "cost/1",
  parse: (value) => ({ ok: true, layer: value as Cost }),
  check: (layer, core) =>
    Object.keys(layer.prices)
      .filter((id) => !core.ids.includes(id))
      .map((id) => ({ level: "error", code: "price-record", at: id, message: `No record has the id "${id}".` })),
};

const doc = { layers: { "cost/1": { prices: { a: 2, z: 5 } }, "light/1": {} } };
checkLayers(doc, [cost], { ids: ["a"] });
// => the error `price-record` at "z" of the layer `cost/1`, then the warning `layer-unknown` of the layer `light/1`
readLayer(doc, cost);
// => { ok: true, layer: { prices: { a: 2, z: 5 } } }
```

### The fragments of a document

A document can have many fragments, for example one file for each owner. `joinLayers` gives the layers of the one document.

- A layer of one fragment stays as it is.
- A layer of two or more fragments goes to `join` of its add-on. Only the add-on knows if the records agree.
- With no add-on of its name, such a layer is the error `layer-twice`. The entry joins no records itself.
- `joinRecords` and `joinSetting` are tools for `join`. The add-on gives the list and the key of its records.
- With the option `equal`, `joinRecords` joins equal records of a key, for example a unit that each fragment declares. A different record is a fault. With the option `text`, the message gives the record of each fragment, for example as canonical JSON.

```ts
import { type LayerJoiner, joinLayers, joinRecords } from "@mark1russell7/coeval/layers";

const costJoin: LayerJoiner<Cost> = {
  schema: cost.schema,
  parse: cost.parse,
  join(pieces) {
    // Each price has one fragment. A price of one record in two fragments is a fault.
    const prices = joinRecords(pieces, (layer) => Object.entries(layer.prices), ([id]) => id, "price of the record");
    return prices.errors.length === 0 ? { ok: true, layer: { prices: Object.fromEntries(prices.items) } } : { ok: false, errors: prices.errors };
  },
};

const a = { name: "a.json", doc: { layers: { "cost/1": { prices: { a: 2 } }, "light/1": {} } } };
joinLayers([a, { name: "b.json", doc: { layers: { "cost/1": { prices: { z: 5 } } } } }], [costJoin]);
// => { ok: true, layers: { "cost/1": { prices: { a: 2, z: 5 } }, "light/1": {} } }
joinLayers([a, { name: "c.json", doc: { layers: { "cost/1": { prices: { a: 3 } } } } }], [costJoin]);
// => no layers, and the error `layer-join` of the layer `cost/1`:
//    The fragments "a.json", "c.json" each have the price of the record "a".
```

A join with a finding gives no layers. Each finding has the field `from`, with the names of its fragments. `checkLayers` examines the joined layers afterward.

| Export | What it does |
| --- | --- |
| `AddOn`, `Layered`, `LayerParse`, `LayerFault`, `LayerFinding` | The contract of an add-on, a document with layers, and the results |
| `checkLayers` | The findings of each layer: the faults of its name and its form, then the faults from its add-on |
| `readLayer` | The read of the layer of one add-on, or `undefined` when the document has no such layer |
| `isLayerName` | The test of a name: a word, a slash and a version, for example `spend/1` |
| `LAYER_CODES`, `LAYER_LEVELS` | The codes `layer-name`, `layer-unknown` and `layer-form`, and the levels `error` and `warning` |
| `joinLayers` | The layers of one document from its fragments, or the findings of the join |
| `LayerJoiner`, `LayerFragment`, `LayerPiece`, `LayersJoin`, `JoinFinding` | The contract of the join of an add-on, a fragment, the layer of one fragment, and the results |
| `JOIN_CODES` | The codes `layer-name`, `layer-twice`, `layer-form` and `layer-join` of a join |
| `joinRecords` | For `join` of an add-on: one list of records of the fragments in sequence. A key that two or more fragments have is a fault |
| `joinSetting` | For `join` of an add-on: the one value of a setting of the whole layer. A different value in a fragment is a fault |
| `RecordsJoin`, `RecordTwice`, `SettingJoin` | The results of the two tools |
| `RecordsJoinOptions` | The options `equal` and `text` of `joinRecords`: a record that is equal to the first record of its key joins it, and the message of a fault gives the records |

## Reactions

The entry `@mark1russell7/coeval/reactions` connects the events of a host to the runs of a schedule (D288).

- An event starts one run of the document of each reaction to its kind. The document reads the event from the root `event`.
- A change of data starts no run and repeats no run.
- An event with an `id` starts each reaction at most one time. The same event again gives the kept answers.
- The kit keeps the answers in memory. Give the option `keep`, or call `forget`, in a program that runs for a long time.

```ts
import { STD_MACHINE, context, schedule } from "@mark1russell7/coeval";
import { reactions } from "@mark1russell7/coeval/reactions";

const nodes = schedule(STD_MACHINE, { context: context({ caps: ["log"] }) });
nodes.set("total", { type: "number", value: 12 });
nodes.set("report", { type: "log", value: [{ type: "ref", value: ["world", "total"] }] });

const kit = reactions(nodes, { perform: (effect) => send(effect.payload) });
kit.set("report orders", { on: "order.saved", run: "report" });
await kit.emit({ kind: "order.saved", id: "order 7" }); // it sends 12
await kit.emit({ kind: "order.saved", id: "order 7" }); // it sends nothing, and it gives the same answer
```

| Name | What it does |
| --- | --- |
| `reactions`, `Reactions`, `ReactionsOptions`, `ReactionTarget` | The kit of a schedule: `set`, `remove`, `emit`, `forget` and the counts of its work |
| `Reaction`, `ReactionEvent`, `ReactionRun`, `EmitOptions`, `ReactionCounts` | A reaction and an event as data, and the answer of a reaction |
| `agreeReactions`, `ReactionEngine`, `AgreeReactionsOptions`, `ReactionAgreement` | A harness that compares the reactions of an engine with fresh runs |
| `REACTION_SPAN`, `REACTION_DURATION`, `REACTION_REPEATS`, `REACTION_FAILURE_EVENT`, `REACTION_ATTRIBUTES` | The names of the telemetry of a run |

## Plans that tune themselves

The entry `@mark1russell7/coeval/tune` has a plan that counts its parts and then changes to a faster plan (D310). Use it for a document that evaluates many times with names that seldom change.

- The first evaluations count the calls of each part and the kinds of its values. The default is 100 evaluations.
- The document then compiles again. Each name that kept one value is a fixed name, thus the pure parts that read only such names fold.
- A folded part compares its names at each evaluation. Another value gets the general code, thus the results stay the same.
- `hotParts` gives the places where hot code starts, for example the body of a closure.
- With the option `regions: jsRegions`, the faster plan has generated JavaScript for its hot parts only (D380). A branch that no evaluation takes keeps its closures.
- A profile is JSON. A host can keep it, and give `hotRegions(jsRegions, profile)` to `prepare` in another process.
- Each change has the span `coeval.tune` and a point of the histogram `coeval.tune.duration`, from the global providers of OpenTelemetry.

```ts
import { context, formulaMachine } from "@mark1russell7/coeval";
import { hotParts, prepareTuned } from "@mark1russell7/coeval/tune";

const machine = formulaMachine({ ops: { mul: (a: number, b: number) => a * b }, pure: true });
const plan = prepareTuned(machine, { type: ["ops", "mul"], value: [{ type: "ref", value: ["names", "rate"] }, 2] }, { after: 10 });
for (let row = 0; row < 11; row += 1) plan.evaluate(context({ names: { rate: 3 } }));
plan.stage; // => "tuned"
plan.profile().fixed; // => ["rate"]
hotParts(plan.profile()); // => the counts of the root: 10 calls, and the kind "number" of its value
```

| Name | What it is |
| --- | --- |
| `prepareTuned`, `TuneOptions`, `TUNE_AFTER` | The plan that tunes itself, its options and the default count of evaluations with counters |
| `TunedPlan` | A `Plan` with its `stage` and its `profile()` |
| `TuneProfile`, `PartCounts`, `NameCounts` | The counts of the plan, of each part and of each name |
| `hotParts` | The parts where hot code starts, the part with the most calls first |
| `hotRegions` | A compiler of regions that reads the counts of a plan |
| `SHAPES`, `Shape` | The kinds of values in the counts |
| `TUNE_SPAN`, `TUNE_DURATION`, `TUNE_FAILURE_EVENT`, `TUNE_ATTRIBUTES`, `TuneOutcome` | The names of the telemetry |

## Reactive schedules

The entry `@mark1russell7/coeval/reactive` has schedules on signals. They have the functions and the meaning of `schedule` (D295).

- `pushPullSchedule` marks the readers of a change, and a read then visits only marked nodes. Use it for a view that reads many clean nodes.
- `pushSchedule` adds `observe` and `flush` (D296). A flush evaluates the changed nodes from the lowest height up, and it gives each listener its new result.
- The option `signals` takes a library of signals. The default is `versionedSignals()`, the small library of the kernel.
- A signal of that library inside a value of the host is a read of the node. Call `changeSignals` after a change of such a signal.
- Each operation with work gives a span and a point through `@opentelemetry/api`.

```ts
import { STD_MACHINE } from "@mark1russell7/coeval";
import { pushPullSchedule, pushSchedule } from "@mark1russell7/coeval/reactive";

const cells = pushPullSchedule(STD_MACHINE);
cells.set("price", { type: "number", value: 20 });
cells.set("total", { type: "add", value: [{ type: "ref", value: ["world", "price"] }, 5] });
cells.read("total"); // => { ok: true, value: 25 }
cells.set("price", { type: "number", value: 30 });
cells.read("total"); // => { ok: true, value: 35 }

const shown = pushSchedule(STD_MACHINE);
shown.observe("price", (result) => console.log(result));
shown.set("price", { type: "number", value: 20 });
shown.flush(); // The listener gets { ok: true, value: 20 }.
```

An adapter to a library of signals is a few lines. The tests examine this adapter to `@preact/signals-core` with `agreeSchedule` (D297):

```ts
import { computed, signal, untracked } from "@preact/signals-core";
import type { SignalLibrary } from "@mark1russell7/coeval/reactive";

const preact: SignalLibrary = {
  signal(first) {
    const held = signal(first);
    return { get: () => held.value, set: (next) => void (held.value = next) };
  },
  computed(code) {
    const held = computed(code);
    return { get: () => held.value };
  },
  untracked,
};
const cells = pushPullSchedule(STD_MACHINE, { signals: preact });
```

| Name | What it is |
| --- | --- |
| `pushPullSchedule`, `ReactiveOptions`, `ReactiveSchedule` | The schedule with dirty marks and a demand |
| `pushSchedule`, `PushSchedule`, `NodeListener` | The schedule with observers and a flush |
| `SignalLibrary`, `ReadableSignal`, `WritableSignal` | The port to a library of signals |
| `versionedSignals` | The library of the kernel |
| `SCHEDULE_ATTRIBUTES`, `SCHEDULE_DURATION`, `SCHEDULE_FAILURE_EVENT`, `SCHEDULE_OVERFLOW_EVENT` | The names of the telemetry |

## Versions and proposals

The entry `@mark1russell7/coeval/versions` keeps the versions of a document and the proposals against a version (D257). It has no I/O and no store.

- A document type gives a change algebra: `empty`, `diff`, `apply`, `read`, `changeText` and `problemText`.
- A version document holds the changes from the version before. `replayAt` gives the document at a version.
- A checkpoint document holds the whole document at one version (D271). Give `replayAt` the checkpoints, and it applies only the versions after the nearest one.
- Make a checkpoint after each version that `isCheckpointVersion` names. `checkpointDrift` compares a checkpoint with the versions.
- A proposal holds changes against one base version, and one decision for each change.
- `decide` applies the kept changes to the head document. A decide that keeps no change makes no version.
- A proposal can have an old base. The result then has the mark `rebased`, with the words of the changes against the head document (D270).
- `rebaseOf` gives this mark before the decide. Show its words to the person who decides.
- Give `rebaseOf` and `decide` the document of the base version as the last parameter. The mark then has `meets`: the positions of the changes that meet a later edit (D396).
- `conflictOf` gives `CONFLICT` when a write read an old version.
- An edit history gives undo and redo of an open document, and tells if it has changes after the last save.

```ts
import { type ChangeAlgebra, decide, rebaseOf, replayAt } from "@mark1russell7/coeval/versions";
import { err, ok } from "@mark1russell7/optional";

type Doc = Readonly<Record<string, number>>;
type Change = { readonly key: string; readonly value: number };

const numbers: ChangeAlgebra<Doc, Change, string> = {
  empty: () => ({}),
  diff: (before, after) => Object.entries(after).filter(([key, value]) => before[key] !== value).map(([key, value]) => ({ key, value })),
  apply: (doc, changes) => ok(Object.fromEntries([...Object.entries(doc), ...changes.map((c) => [c.key, c.value])])),
  read: (data) => (typeof data === "object" && data !== null ? ok(data as Doc) : err(["not a record"])),
  changeText: (change) => `set ${change.key} to ${change.value}`,
  problemText: (problem) => problem,
};

replayAt(numbers, [{ version: 1, changes: [{ key: "a", value: 1 }] }], 1);
// => { tag: "ok", value: { a: 1 } }
const changes = [{ key: "a", value: 2 }, { key: "b", value: 3 }];
decide(numbers, { version: 1, doc: { a: 1 } }, { base: 1, changes }, [1]);
// => ok: the document { a: 1, b: 3 }, the decisions ["dropped", "kept"], and the changes of one new version
decide(numbers, { version: 2, doc: { a: 5 } }, { base: 1, changes }, [1]);
// => ok, with rebased: { base: 1, head: 2, words: ["set a to 2", "set b to 3"] }
rebaseOf(numbers, { version: 2, doc: { a: 5 } }, { base: 1, changes }, { a: 1 });
// => { base: 1, head: 2, words: ["set a to 2", "set b to 3"], meets: [0] }
```

| Name | What it is |
| --- | --- |
| `ChangeAlgebra` | The functions of a document type that the core uses. The type is structural |
| `VersionDoc`, `ProposalDoc`, `ProposalEnd`, `ProposalDecision`, `PROPOSAL_DECISIONS` | The stored documents. The key `K` names the field of the subject |
| `versionId`, `proposalId` | The ids `<subject>-v<version>` and `<subject>-p<number>` |
| `replayAt`, `ReplayProblem`, `replayProblemText` | The document at a version from the versions in any order, or the problem. It takes the checkpoints as an optional list |
| `CheckpointDoc`, `checkpointId` | The stored checkpoint and its id `<subject>-c<version>` |
| `isCheckpointVersion`, `CHECKPOINT_EVERY`, `nearestCheckpoint` | The versions that get a checkpoint, and the checkpoint that a replay starts from |
| `checkpointDrift` | The changes from the replay to the document of a checkpoint. A good checkpoint has none |
| `checkpointProblems`, `readCheckpoint` | The checks of a checkpoint document |
| `firstChanges` | The changes of version 1: the diff from the empty document |
| `changeWords` | The words of each change of a list, each with the document before it |
| `decide`, `Decision`, `DecideProposal`, `DecideProblem`, `decideProblemText` | The kept changes on the head document, or the problem |
| `DocAt` | A document and its version number |
| `rebaseOf`, `Rebase` | The mark of a proposal on an old base: the base, the head and the words of each change against the head document |
| `changesThatMeet` | The positions of the changes that meet a later edit of the same part of the document |
| `conflictOf`, `VersionConflict` | The conflict rule of a write |
| `versionProblems`, `proposalProblems`, `readVersion`, `readProposal`, `FieldProblem` | The checks of the two documents, with a JSON Pointer to each bad field |
| `EditHistory`, `historyOf`, `recordEdit`, `EditOptions`, `EDIT_HISTORY_LIMIT` | The edit history of an open document. Edits of one group in a time window are one step of undo |
| `undo`, `redo`, `canUndo`, `canRedo` | The document before and after the present one |
| `markSaved`, `isDirty` | The mark of a save, and the changes after the last save or load |
| `mapHistory` | A change of each document of the history that is not an edit, for example a move to another place |

## Queries over tables

The entry `@mark1russell7/coeval/query` has the document `query/1`: a query over tables as JSON (D261). It has no I/O and no store.

- `checkQuery` checks a document against the fields of its tables. Each problem names its place as a JSON Pointer.
- `evaluateQuery` is the reference evaluator over rows. Another evaluator, for example a compiler to SQL, must give the same result.
- `parseSql` and `printSql` are the SQL form of a document. `parsePipeline` and `printPipeline` are its form as an aggregation of MongoDB.
- `parseCypher` and `printCypher` are a small part of openCypher for a query with steps along links (D269). `checkCypher` checks its names against a catalog.
- The filter language is an input. Give the module `@procedures/client/query` as it is.
- A query follows a `ref` column with a join on `_id` (D263). The field of the `ref` column names its table in `table`.
- `bindQuery` gives the stored form of a query, with ids in the place of names (D264). After a rename, `nameQuery` gives the new names.
- A query has inner, left, right and full joins, and `distinct` (D268).
- `sets` joins the result with other queries: `union`, `union-all`, `intersect` and `except`, from left to right.
- A total is `count`, `sum`, `min`, `max`, `mean`, `median` or `percentile`. `percentile` has a `percent` from 0 to 100.
- `bucket` gives the start of the bucket of a number, for a count by hour or by day (D385). The value `{ "op": "bucket", "args": [{ "column": "o.at" }, { "value": 86400000 }] }` is the start of the day in UTC.
- `with` gives names to queries, and the other parts read them as tables (D341). A recursive part walks a tree. It has a limit on its steps.
- `from`, a join, `$in` and `$nin` take a query in the place of a table or of a list.
- `windows` adds a cell to each row (D342): `rank`, a running total with `sum`, or the row before with `lag`. Rows with equal values in the order are ties.
- `unwind` gives a row for each element of a list. The field has the type `list`, with the type of its elements in `items`. `sqliteListOf` makes the stored text of a list.
- `startIncremental` keeps the result of a query with joins and groups (D370). `apply` takes the changed rows, and computes only their groups again. `incrementalFit` tells if a query fits.
- The SQL form has each part but `unwind` and `windows`. The pipeline form has these two parts, and does not have each other part.

```ts
import * as filters from "@procedures/client/query";
import { evaluateQuery, parseSql } from "@mark1russell7/coeval/query";

const orders = {
  fields: [{ name: "part", type: "text" }, { name: "count", type: "number" }],
  rows: [
    { id: "a", values: { part: "bolt", count: 4 } },
    { id: "b", values: { part: "nut", count: 10 } },
    { id: "c", values: { part: "bolt", count: 6 } },
  ],
};

const parsed = parseSql("SELECT part, SUM(count) AS total FROM orders GROUP BY part");
if (parsed.ok) evaluateQuery(parsed.query, new Map([["orders", orders]]), filters);
// => the rows { part: "bolt", total: 10 } and { part: "nut", total: 10 }
```

`compileSqlite` gives SQL text for SQLite (D262). The text has no value: each value is a parameter. The text has no name of the document: the caller gives the stored name of each table and column.

```ts
import { compileSqlite, readSqliteRows } from "@mark1russell7/coeval/query";

const names = new Map([["orders", { table: "t_7f3a", id: "row_id", fields: { part: "f_01", count: "f_02" } }]]);
const compiled = compileSqlite(query, new Map([["orders", orders.fields]]), names, filters);
if (compiled.ok) {
  const statement = db.prepare(compiled.sql.text);
  statement.setReturnArrays(true);
  readSqliteRows(compiled.sql.columns, statement.all(...compiled.sql.parameters));
}
```

SQLite gives the rows of the evaluator, except for the parts that differ by design. These parts are the order of ties, the collation of text and the last bits of a sum with a fraction. A stored cell of a wrong type and the limits also differ. The module comment of `query-sqlite.ts` tells each one.

`explainSqlite` tells how SQLite runs a query, in plain words (D363). It proposes an index for each table that SQLite reads as a whole:

```ts
import { explainSqlite, sqliteIndexText, sqlitePlanText } from "@mark1russell7/coeval/query";

const plan = db.prepare(sqlitePlanText(compiled.sql)).all(...compiled.sql.parameters);
const explained = explainSqlite(compiled.sql, plan, names, { rows: new Map([["orders", 1200]]) });
explained.steps[0]?.text; // => 'Read each row of "orders" (1,200 rows).'
for (const index of explained.proposals) db.exec(sqliteIndexText(index, names));
```

A host that made indexes gives them in `indexes`, and each step then names its index. With the statistics of `ANALYZE`, a step also has the mean count of rows for each value.

A join through a `ref` column reads the columns of the linked row:

```ts
const tables = new Map([
  ["orders", { fields: [{ name: "part", type: "ref", table: "parts" }], rows: [{ id: "a", values: { part: "p1" } }] }],
  ["parts", { fields: [{ name: "name", type: "text" }], rows: [{ id: "p1", values: { name: "bolt" } }] }],
]);
const query = {
  format: "query/1",
  from: { table: "orders", as: "o" },
  joins: [{ table: "parts", as: "p", on: [{ left: "o.part", right: "p._id" }] }],
  select: [{ column: "p.name", as: "part" }],
};
evaluateQuery(query, tables, filters);
// => the row { part: "bolt" }
```

A live query keeps its result while the rows change (D362). Each change gives the rows that leave a place and the rows that get one:

```ts
import { applyLivePatch, crossingsOf, liveQuery } from "@mark1russell7/coeval/query";

const start = liveQuery(query, tables, filters, { position: 41 });
if (start.ok) {
  let shown = start.live.rows();
  const change = start.live.apply([{ table: "orders", id: "d", values: { part: "bolt", count: 9 } }], 42);
  if (change.ok) {
    shown = applyLivePatch(shown, change);
    crossingsOf(change).entered; // => the keys of the rows that are new in the result
  }
}
```

The result is always that of `evaluateQuery` over the same rows. A change reads only the changed rows, the elements of their lists, their matches in the joins and the totals of their groups. A query with `sets`, `with`, `windows` or a query in a query evaluates in full for each change. A host that reads a log gives the position of each batch, and an old batch does nothing.

A saved query has ids, so a rename does not change it. A step follows a link by its name, and `expandQuery` gives its joins:

```ts
import { bindQuery, evaluateQuery, expandQuery, nameQuery } from "@mark1russell7/coeval/query";

// The catalog of the store has the records of its tables, columns and links, each with its id and its current name.
const bound = bindQuery({
  format: "query/1",
  from: { table: "people", as: "p" },
  joins: [{ of: "p", via: "beds", as: "b", pairs: "stay" }],
  where: { "stay.role": "guest" },
  select: [{ column: "p.name" }, { column: "b.label", as: "bed" }],
}, catalog);
// => save bound.query. It has "bound": true, the id of the link and the side that the step goes to.

const named = nameQuery(bound.query, catalogOfNow);
const plain = expandQuery(named.query, catalogOfNow);
evaluateQuery(plain.query, tables, filters);
```

Each of these functions gives `ok: false` and its problems when the catalog does not have a record. `pairs` names the join table of a link from many to many, so the query reads the data of the link. With no `pairs`, the result does not have the columns of that table.

Each evaluation makes one span, `coeval.query.evaluate`, with the tracer of the global provider of OpenTelemetry. `@mark1russell7/otel-ts` starts that provider. The span has an outcome and three counts. It has no name of a table or a column, and no value.

Each change between names and ids makes one span and one point of the histogram `coeval.query.names.duration`. A thrown error also makes a log record in the same trace. These signals have no name, no id and no value.

| Name | What it is |
| --- | --- |
| `QueryDocument`, `QUERY_FORMAT`, `QUERY_SCHEMA` | The document `query/1` and its JSON Schema |
| `parseQuery`, `checkQuery`, `QueryProblem` | The check of the form, and the check against the fields of the tables |
| `tablesOfQuery` | The tables that a document names |
| `QueryBody`, `QuerySet`, `SET_OPERATIONS`, `MAX_QUERY_SETS` | The parts of one query, one set operation, its names and the limit of the list |
| `linksOfQuery`, `joinOfLink`, `QueryLink` | The `ref` columns of the tables of a query with the columns of the linked tables, and the join that follows one |
| `QueryField`, `QUERY_COLUMN_TYPES` | A field of a table, and the types that a query can read. A field of another type is not a column |
| `FilterLanguage`, `FILTER_OPERATORS`, `FILTER_POLICY` | The filter language as an input, and the operators that a query uses |
| `evaluateQuery`, `QueryTableData`, `QueryLimits`, `QueryResult` | The evaluator, its rows, its limits on rows and time, and its result |
| `liveQuery`, `LiveQuery`, `QueryRowChange`, `LiveChange` | A query that keeps its result while the rows change, and the changes that it takes and gives |
| `applyLivePatch`, `crossingsOf` | A list of shown rows after a change, and the rows that enter and leave it |
| `parseSql`, `printSql`, `parsePipeline`, `printPipeline` | The text forms |
| `problemsInText`, `QueryTextProblem`, `TextPlace` | The place in a text of each problem of its document |
| `compileSqlite`, `SqliteNames`, `SqliteQuery` | The SQL text for SQLite, with parameters and the stored names of a name map |
| `sqliteIndexText`, `sqliteIndexName` | The SQL and the name of an index |
| `sqlitePlanText`, `explainSqlite` | The question for the plan of SQLite, and the plan in plain words with its proposals of indexes |
| `sqliteCellOf`, `readSqliteRows` | The stored form of a cell, and the rows of the evaluator from the rows of SQLite |
| `bindQuery`, `nameQuery`, `StoredQuery`, `NamedQuery`, `QueryStep` | The stored form of a query with ids, the form with the current names, and a step along a link |
| `expandQuery`, `tablesOfCatalog` | The plain joins of a query with steps, and the fields of the tables of a catalog, with names or with ids |
| `parseCypher`, `printCypher`, `checkCypher`, `CypherLabel` | The Cypher form of a query with steps, and the check of its names against a catalog |
| `parseNamedQuery`, `nearNames` | The check of the form of a query with steps, and the near names of a name that does not exist |
| `bindProgram`, `nameProgram` | The same change for the columns that a formula reads |
| `readsOfQuery`, `readsOfProgram`, `QueryRead` | Each table, link and column that a stored query or a stored formula reads, with its place in the document |
| `QueryCatalog` | The tables, columns and links of a store, with their ids and their current names |
| `QUERY_NAMES_DURATION`, `QUERY_NAMES_FAILURE_EVENT` | The names of the histogram and of the log record of these changes |
| `QUERY_SPAN`, `QUERY_COMPILE_SPAN`, `QUERY_ATTRIBUTES`, `QueryOutcome` | The names of the spans and their attributes |

## License

MIT
