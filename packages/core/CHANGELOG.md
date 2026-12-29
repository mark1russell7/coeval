# Changes of `@mark1russell7/coeval`

The GitHub release of a version shows the section of that version. Each decision `D<n>` is in `docs/DECISIONS.md`.

## 0.43.2

### Patch Changes

- 55d546d: The entry `/versions` has `inverseOf`: the changes that undo a list of changes, for each change algebra (VER.INVERSE).

## 0.43.1

### Patch Changes

- Release the files that the current dependencies build. The shipped files differed from npm at the same version, and no code of the package changed (a dependency or tool update).

## 0.43.0

### Minor Changes

- ffbcd1a: `domainModule` writes the module of a domain from its definition as data, and the module carries a content id. `domainContentId` gives the id: a hash of the definition. Two installed copies of one module thus merge, and two versions are a conflict that names both ids. When only one of two equal domains has an id, the merge keeps the domain with the id. Thus a domain with no id does not hide a conflict of two ids. MINOR: a merge can give a conflict that it did not give before, and before 1.0.0 such a change is a MINOR.

## 0.42.3

### Patch Changes

- 076d5f9: The mark of a proposal on an old base names the changes that meet a later edit. The entry `/versions` has the new function `changesThatMeet`. `rebaseOf` and `decide` take the document of the base version as a new optional parameter. A decide on an old base also gives a problem for a value that is not a change, and it does not throw. PATCH: before 1.0.0, a feature is a PATCH.

## 0.42.2

### Patch Changes

- 22eae7a: A held error of another copy of the kernel gives its error in each engine. The new export `isHeld` tells if a value is a held error of this copy or of another copy. A stack overflow in SpiderMonkey, an `InternalError` with the text "too much recursion", gives `#DEPTH!`. Before, it gave `#CALC!`. PATCH: before 1.0.0, a feature and a fix are a PATCH.
- 22eae7a: `explainSqlite` proposes one index for each part of an `$or`. Before, a filter with only an `$or` got no proposal, and SQLite read each row. The sources of `compileSqlite` have the new optional field `either`. PATCH: a feature before 1.0.0.
- 22eae7a: A live query with `unwind` or `distinct` changes by the changed rows alone. Before, such a query evaluated in full for each change. The key of a row has the places of its list elements, or the cells of its equal rows. PATCH: a feature before 1.0.0.
- 22eae7a: The bench has three speed gates for the entry `/query`. One gate compares the evaluator with code by hand, and one compares a live query with a full evaluation. The third gate compares the SQLite form with SQL text by hand. PATCH: the code of the package does not change.

## 0.42.1

### Patch Changes

- 50d9d8a: The declarations of the build mark each exported name with `export`, because the new version of the build tool prints them so. The API is the same.
- 50d9d8a: A computed column of `query/1` can have the operation `bucket`: a number and a fixed width above 0. It gives the largest multiple of the width that is not above the number, for example the hour or the day of a time. The evaluator, `compileSqlite`, the SQL form and the pipeline form have it. PATCH: before 1.0.0, a feature is a PATCH.

## 0.42.0

### Minor Changes

- 7cd163f: `decodeValue` and `decodeLog` read a document without an evaluation, and a log has one entry for each address.
  
  - `decodeValue` reads only the forms that `encodeValue` writes. Each other document gives `#VALUE!` with the place of the part. Before, it evaluated the document as a formula. Thus a log from another program could spend the work limit for each value, or give a closure.
  - `decodeValue` needs only the domains of the machine. A document of any depth decodes. An extension of a profile with the name `domain` no longer changes the result.
  - `decodeLog` gives `#VALUE!` for a second effect at an address. `replayer` and `encodeLog` throw a `TypeError`. Before, a replay used the last of the two effects.
  - A recorder serves one run. It throws for the effects of a second run, and the host does not get them. Make a recorder for each run.
  
  MINOR before 1.0.0: `decodeValue` refuses documents that it evaluated before, and a recorder refuses a second run.
- 7cd163f: A kind of effects keeps its keys in `conforms`, `effectsOf` and `factsOf`.
  
  - `effectsOf` and the field `effects` of `DocFacts` give a list of `Cap`. A kind stays a text with dots. When a key holds a dot, the kind is the list of its keys.
  - `capOf` is new. It gives the capability with the given keys, and `capKeys` gives the same keys back.
  - The fields `effects` and `verbEffects` of a contract also take a list of keys for each kind of effects. The answer of the hook `facts` takes it too.
  - `conforms` compares the keys of an effect with the declaration. Before, the kind `["fs", "read.json"]` passed under the declaration `fs.read`.
  - A reason shows a kind with such a key as the JSON of its keys.
  
  MINOR before 1.0.0: the type of the two results changes from texts to capabilities.
- 7cd163f: The plan, the reference, the stepper and `conforms` share the functions for capabilities, handlers and keys.
  
  - `intersectCaps` gives one canonical list. It is one of the two lists itself when the other list permits each of its capabilities. Each other result has no capability two times, and none that another one permits. A read of the root `caps` thus gives one list in each tier.
  - A part has `handled` only when a rule `grant` of its kind covers the part. Before, the reference and `conforms` gave it to each part, and the plan gave it to each part of a kind with one such rule.
  - In a run, a clause permits only the kinds that the rule `grant` reads from the document. `check` and the run thus agree.
  - `lookupKind` refuses an alias with a target key that is not a key, for example `-1` or `1.5`.
  - `stepOf` throws a `TypeError` for a construct with a step that the ladder does not have. Before, the document passed as a document of the lowest step.
  
  MINOR before 1.0.0: a host can see another result for these inputs. No export changes.
- 7cd163f: `plan.evaluateEach(positions, context, options)` evaluates one plan at many positions, for example in each row of a sheet column. The root `self` is the position, and the results are those of one `evaluate` for each position. `agree` compares it as the default tier `each`. MINOR: a new method on the interface `Plan`. An object that implements `Plan` needs the method.
- 7cd163f: The plan, the reference, the stepper, `conforms` and the recorder read the answer of a host in one way.
  
  - An answer with a function `then` waits, also a promise of another realm and a thenable of a library. Before, such an answer was the value of the effect, and the next step started too early.
  - The option `concurrency` of `all` counts only as a finite number of 1 or more, rounded down. Each other value gives the default: each part. Before, `NaN` started no part and gave a list of holes.
  - In a run without `perform`, an effect under a parent that cannot wait gives `#CALC!`, as in a run with `perform`.
  - The doc comment of `stepper` states its effects.
  
  MINOR before 1.0.0: a host can see another result for these inputs. No export changes.
- c1a0dd0: A cache keeps no result of a stack overflow of the host. This is true for a durable result and its verification, for a plan of `planner`, for the fold of a part and for a schedule. Before, a document that caught the overflow left its value in the cache. Each engine and each copy of the kernel keeps the code of a thrown error (D208). A stack overflow in an effect gives `#DEPTH!` in place of `#CALC!`. A host cell keeps its own code in place of `#CYCLE!`.
  
  MINOR: a caller can see the changed codes. Before 1.0.0, a breaking change is a MINOR.
- c1a0dd0: `prepare` compiles a closed pure part that a document holds at many places two times at most. `decodeValue` decodes it two times at most. Before, the time doubled with each level of such a chain. A shared part with a free name counts work for each place. Past a limit, the plan fails with `#WORK!` (D345). The limit is the larger one of `maxWork` and `WORK_LIMIT`. MINOR, because the result changes for a document past the limit.
- c1a0dd0: The short path of a resolution follows each form of a reference. The forms are the type `ref`, the type `["ref"]` and a reference to the kind `ref`. Before, a plan gave a reference with a list type as data, and a traced evaluation followed it. A host thing that answers with a reference gets one question for the keys, not two (D206). MINOR, because the result of a plan changes for such a document.
- 7cd163f: A stop of a run ends each runner that waits, also in a traced run and in the items of `all`. Thus the `finally` code of each runner runs, and the frame of a handler ends. A run removes its abort listener at its end, and `StopSignal` has the optional function `removeEventListener`. A slow item of `all` collects no reaction for each step of the fast items. MINOR: before 1.0.0, a change of behaviour raises MINOR.
- c1a0dd0: MINOR: before `1.0.0`, a breaking change increases MINOR. Past its limit of work, a check of types gives `#WORK!`, and `fits` and `join` give the top. A key past 16,000,000 characters is `undefined`. Thus some calls give other answers (D207).
  
  - **A pass of types has a count of work (TYPE.WORK).** `typeCheck`, `check` with `types: true`, `typeFromSchema`, and `fits` or `join` outside a check count one point for each step of a walk of types. The limit is `maxWork` of the machine, or `WORK_LIMIT`. Before, a step into a shared union or a schema object at two places took a time that doubled with each level.
  - **`encodeValue` writes a container at two places one time (EXT.ENCODE).** The document shares its parts, and the work grows with the count of distinct containers.
  - **`typeFromSamples` gives one type for each place of a shared sample (TYPE.SHARED).** The limit of the repeated readings does not change.
  - **`argsKey` and `documentKey` read each distinct part one time (TREE.KEY-ROOM).** A key with more than 16,000,000 characters is `undefined`. Thus such an argument of `tree.at` gives `#VALUE!`, and so does such a value of a higher-order attribute. The reason names the limit.
- 7cd163f: A closure of another evaluation spends the work of the evaluation that applies it. An operation, for example `map`, stops with `#WORK!` at the limit `maxWork` of its own machine. A call from the host after the end of an evaluation still starts a new count.
  
  MINOR before 1.0.0: an evaluation that applies such a closure can give `#WORK!`.

### Patch Changes

- c1a0dd0: A split of a value into its parts allocates less memory. `splitParts` makes no helper functions at each call, and a value that is one part gets a path with no walk. With Node 26, a split of one part allocates 240 bytes in place of 1,040. A split of a record with three named fields allocates 1,850 bytes in place of 3,720. `prepare` of a formula with five documents allocates approximately 11 % less. `prepare` also takes less time in its first calls, because the engine does not compile the code of a split again. The parts and the results do not change.
- c1a0dd0: `check` splits the value of each document one time in each walk, and it asks the ladder without the record of the rungs. It allocates approximately half of the bytes for each node. No result changes (D211). PATCH: no export changes.
- c1a0dd0: A closure with a step document keeps each root of its context when its data can lead to another root. Before, a cache kept an old closure after a change behind such a reference (D344).
- 7cd163f: A compilation that throws outside a compiler fails at the place of its part, and not at the root of the document. An untaken part of that type does not fail the document. `evaluate` and `run` give a trace for such a document, and they do not throw. The split of a deep shape and the check of a step `tree.at` read a value of any depth. A trace makes the text of an object `self` one time.
  
  PATCH: this change corrects results, and it adds no export.
- c1a0dd0: A domain can have a content id in the new optional field `id`. Two installed copies of one domain with one id merge, and two ids under one name are a conflict that names both (D346).
- c1a0dd0: An evaluation that a host operation starts has its own fixed point, thus it no longer gives the value of the first round. A fixed point has the largest limit of its circular attributes, not the limit of its leader (D348).
- 7cd163f: `prepareTuned` of the entry `/tune` gives the option `regions` only the hot parts of the document. A branch that no evaluation takes keeps its closures. The new function `hotRegions` does the same for a host that keeps the counts of a plan. PATCH: a new function of an entry.
- c1a0dd0: A signature of an operation can have type variables in `vars`. The check of types finds them from the arguments, thus it knows the parameter types of a function argument, for example for `map` (D350).
- 7cd163f: The analyses of a graph of nodes call the graph functions of `@mark1russell7/collections`, and the core has no copy of them. The range of that package is `^0.12.8`. PATCH: the results do not change.
- c1a0dd0: The entry `/query` has live queries (D362). `liveQuery` starts a query over the rows of its tables, and `apply` takes changed rows. It gives the rows of the result that leave a place and those that get one, with their keys. The result is always that of `evaluateQuery`. `applyLivePatch` applies a change to a list, and `crossingsOf` gives the rows that enter and leave.
  
  Each total has a derivative, thus one changed row does not read its group again. Only a sum or a mean of numbers with a fraction does.
  
  PATCH: new exports only.
- 7cd163f: The new entry `@mark1russell7/coeval/tune` has `prepareTuned`: a plan that counts its parts at its first evaluations. It then changes to a faster plan, in which each name that kept one value is a fixed name. The results stay those of `prepare`. `hotParts` gives the places where hot code starts, with the kinds of the values there. PATCH: a new entry.
- 7cd163f: `prepare` takes linear time for a function with many parameters. The test of a list with different items (`distinct`) uses a set for its texts and numbers. It goes after the test of the shape of each item, thus a list with both faults gives the reason of the shape.
  
  PATCH: this change is a correction of speed, and it adds no export.
- 7cd163f: `print` gives a text that `parse` reads back. A record construct in a field of data gets parentheses, thus it comes back as a construct. A kind with the one key `ext.number` or `ext.undefined` has no text of a literal. A step with a literal key in `lit` after a reference has no text, because `parse` reads the key as a step of the reference.
  
  The new function `normalForm` gives the one document that `parse` gives for a text. `parse(profile, print(profile, doc))` is equal to `normalForm(profile, doc)`. `checkSyntax` also writes a list, a record and a record construct in each field of data.
  
  PATCH: before 1.0.0, a new export and a correction raise PATCH.
- c1a0dd0: The entry `/query` keeps the result of a query. `startIncremental` gives a plan for a query with groups and with inner and left joins. Its `apply` takes the changed rows and computes only the groups of those rows again. The result is equal to `evaluateQuery` over the rows in the order of their ids. PATCH: before 1.0.0 a new feature is a PATCH.
- c1a0dd0: The entry `/query` reads the rows of other queries. `with` has named parts, `from` and a join take a query, and `$in` and `$nin` take a query in the place of a list. A recursive part walks a tree, and a part with too many steps gives a typed problem. SQLite and the SQL form give the same rows. PATCH: before 1.0.0 a new feature is a PATCH.
- c1a0dd0: The entry `/query` has windows and lists. `windows` gives each row its rank, a running total or a cell of the row before, in the partitions and the order of the window. `unwind` gives a row for each element of a list. SQLite and the pipeline form give the same rows, also for ties. PATCH: before 1.0.0 a new feature is a PATCH.
- c1a0dd0: The entry `@mark1russell7/coeval/query` has two new functions. `readsOfQuery` gives each table, link and column that a stored query reads, also in the queries of `sets`. `readsOfProgram` gives each column that a stored formula reads. Each read has the kind of the record, its id and its place in the document. A store uses them to check each id and to find the readers of a record. PATCH: a new feature before 1.0.0.
- c1a0dd0: The short path of a resolution has one function for the test at its end, not two. Its optimized code is again the code before the change of DEREF.QUICK for references at the end of a path. No result changes. PATCH: no export changes.
- c1a0dd0: The function that follows a reference is smaller, thus V8 can copy it into both places of the walk of a path. A path with a step document uses this walk. No result changes. PATCH: no export changes.
- c1a0dd0: The function that calls the evaluator of each document is smaller, thus V8 can put it into its caller early. Its paths for an error and for an exception are functions of their own. No result changes. PATCH: no export changes.
- c1a0dd0: The entry `/query` has the indexes and the plan of a query in SQLite (D363). `sqliteIndexText` gives the SQL of an index. `explainSqlite` reads the rows of `EXPLAIN QUERY PLAN`: each step has its table, its index, its count of rows and one plain sentence. It also proposes an index for each table that SQLite reads as a whole.
  
  The text of `compileSqlite` changes: SQLite uses an index for `$gt`, `$gte`, `$lt`, `$lte` and `$in`. Before, it read each row of the table. The rows of the result stay the same.
  
  PATCH: new exports, and a fix of the speed.
- 7cd163f: A syntax profile can describe a formula language of tables. The new options are `caseless`, `refs.unicode`, `refs.quotes: "brackets"`, `refs.call` and `literals.numbers: "loose"`. The new function `parseSpans` gives a document with the place of each part. `spanAt` finds the text of the part at the place of an `EvalError`. PATCH: before 1.0.0, a feature is a PATCH.
- c1a0dd0: The order of the fields of a tree no longer changes the depth of a forward. A chain of demands that is too long for the stack, for example 2000 boxes, gives its value in each order of the fields (D349).

## 0.41.0

### Minor Changes

- 8b9d193: `conforms` finds more faults. The check C4 of a pure kind also changes the world and the capabilities of the context.
  A parameter of a signature with no member gives the new finding `samples`. Give a member in the option `results`, or in the list `samples` of the domain. A signature with more than 64 combinations gets lists of arguments that hold each member of each parameter. The option `seed` gives these lists.
  
  MINOR: `Obligation` has the new member `samples`, and code that passed before can get a finding. Before 1.0.0, a breaking change is a MINOR.
- 8b9d193: `checkSteps` gives the new problem `duplicate-id` for a step with the ID of an earlier step. `checkSteps`, `dataEdges`, `layers` and `isAllowedOrder` take linear time, and a step can read 300000 names. This is a MINOR before 1.0.0: `OrderProblem` has a new value that a caller can meet.
- 8b9d193: The parser of a syntax profile keeps the precedence of two symbols of one flat kind, for example `&&` and `and`. `maxDepth` of a profile counts the depth of the document. Thus a left chain with more than 255 steps, for example `1 - 1 - ...`, gives an issue with the default limit. Set `maxDepth` for longer chains. Each span of an issue is inside the text. `checkSyntax` also reads the second symbols of a kind.
  
  MINOR: before 1.0.0, a change of behaviour that callers can rely on raises MINOR.
- 8b9d193: A node of the tree gives its parts the types of `self`. With `types: true`, a formula in an attribute knows the types of the other parts of the node and of the `self` at `parent`. A type rule can have `attributes: true`: the check then types a part after the parts that it reads. MINOR: a check with `types: true` can give an issue in a node that it accepted before.
- 8b9d193: The run side has types. A runner holds a type rule in its field `type`, and the standard evaluators and runners have rules. `Kind.input` gives the type of the value of a document, and `checkProcedure` compares the body of a procedure with its entry. `PartType.names` can be a function. The result of a kind with an effect is a boundary for guards. This is a MINOR before 1.0.0: a check with `types: true` can find new issues in a document of the standard world.

### Patch Changes

- 8b9d193: The ok result of `agree` lists the tiers that it compared, waived and skipped, in the fields of the new type `TierReport`. The new option `complete` refuses a waived or a skipped tier. `agree` also reads the host observer after a waived tier, thus the next tier does not disagree for that reason. This is a PATCH before 1.0.0: a new option and new fields.
- 8b9d193: `refsOf` gives the place of the binding of each reference that is not free, in the new field `binding` of `RefUse`. The scope rules of the kinds give it. Thus it is correct for a step of `seq`, a binding of `let`, a clause of `handle` and a kind of a host.
- 8b9d193: A schedule gives no stale value after a read through a bound name. A reference in the bound value can lead to a root of the host, and the list of the reads did not show that read. The evaluation adds a read of each whole root for it. PATCH: a fix.
- 8b9d193: `schedule` has the option `dataEdges`. The graph then has an edge for each reference in the data of the host and in a literal. Thus a host finds a cycle through data before a run. The default keeps the graph. PATCH: before 1.0.0, a new option with a default is a PATCH.
- 8b9d193: A walk of a host value does not use the stack of the host for its depth. `encodeValue`, `defineLanguage`, `mergeMachines`, `argsKey`, `documentKey`, the JSON of a tree, `stepper` and the codec of its configurations accept a value of 100,000 levels. A cycle in the data half of a language gives an error with its path.
- 8b9d193: The text forms of `query/1` keep a column whose name starts with `$`. `printPipeline` writes `{ $getField: { $literal: "$tag" } }` for such a column in a join on two pairs or more, and `parsePipeline` reads this form. Before, the text had `"$$tag"`, which is a variable. A key of `_id` has no `$` at its start. `parseSql` gives a total of such a column a correct name, for example `sum_tag`.
- 8b9d193: `mapRefs` and `mapDocs` build the new document one time. Many changes in one list take linear time, and a deep change does not overflow. `mapRefs` does not go into the steps of a reference that got a change. `check` gives the correct JSON path for a step of a bare path.
  
  PATCH: this change corrects faults, and it adds no export.
- 8b9d193: A contract declares which effects commute, in the new field `commutes`. `stepsOf` gives the steps of a document, and `effectEdges`, `isAllowedOrder` and `layers` take the relation of `stepsCommute`. `effectConflicts` finds parts that run at the same time and whose effects do not commute (D298).
- 8b9d193: `generate` has two new options. `maxWidth` is the most parts of a list or a map. `alphabet` gives the names, the fields, the texts and the numbers. The new type `GenerateAlphabet` describes the alphabet. This is a PATCH before 1.0.0: two new options, and the defaults give the same documents.
- 8b9d193: `generate` gives a clause of a handler an effect kind that the types declare, or a kind above it, and one part. Before, the kind was any JSON value, thus almost no clause answered an effect. A world without a kind with the rule `grant` gets the same documents for the same seed.
- 8b9d193: `prepare` takes the option `regions`. The new export `jsRegions` joins formula documents that are next to each other into one function of generated JavaScript. Use it for a plan that evaluates many times. The results, the errors and the places stay the same. `agree` compares such a plan as its default tier `regions`.
- 8b9d193: The new function `generateTreeKinds` gives tree kinds with random contracts for property tests, and the options of `generate` for them. The new option `paths` of `generate` gives the full paths that the references of a part prefer.
- 8b9d193: The type of `self`, `world` or `event` in the option `rootTypes` can be a function (`PathTypes`). The check asks it only for the paths that a reference reads, and one time for each path. A type rule reads such a type with `TypeInput.rootPath`. PATCH: before 1.0.0, a new feature is a PATCH.
- 8b9d193: The new entry `/reactions` has the reaction kit. `reactions` starts a run of a node at an event of the host. An event with an `id` starts each reaction at most one time, and a change of data repeats no run. `agreeReactions` compares an engine with fresh runs. Each run has a span, a duration and, after a failure, a log record. PATCH: before 1.0.0, a new entry is a PATCH.
- 8b9d193: The README file shows an adapter from `@preact/signals-core` to the port of `/reactive`. The tests examine both reactive schedules on it with `agreeSchedule` (D297).
- 8b9d193: The entry `/reactive` has `pushSchedule`, a push schedule by height. A host observes nodes, and `flush` evaluates only the changed nodes that they need. Each listener gets only changed results (D296).
- 8b9d193: The new entry `/reactive` has `pushPullSchedule`, a schedule with dirty marks. A change marks the readers of a node, and a read then visits only marked nodes. It uses a small port to a library of signals. A signal inside a value of the host is a read of the node (D295).
- 8b9d193: `fits` without `gradual` is reflexive for a function type whose parameter is a union with `unknown`. Thus `join` of such a type with itself gives the type, not a union of two equal types. This is a PATCH: a correction of a result.
- 8b9d193: A syntax profile has five new options. `literals.data` reads JSON lists and records, `calls.quoted` reads a call name in backticks, and `args: "pairs"` reads `record("a", 1)`. `refs.dollar` puts `$` into names, and `literals.signed: "words"` reads `-Infinity`. A step of digits keeps its zeros, for example `a.007`. PATCH: before 1.0.0, a feature and a fix are a PATCH.
- 8b9d193: A syntax profile has the option `literals.decimal`. A number then gives a document of that kind with its exact text, for example `{ type: "dec", value: "0.10" }`. PATCH: before 1.0.0, a feature is a PATCH.
- 8b9d193: The package exports the readers of a value type for the type rules of a host: `isUnknown`, `itemOf`, `fieldTypeOf` and `fnOf`. `typeFromSamples` takes linear time for wide records, and a host object at many places does not double its work. `typeFromSchema` reads a 0 of `const` and `enum` as 0 and `-0`, as JSON Schema does.
  
  PATCH: before 1.0.0, a new export that is backward compatible raises PATCH.

## 0.40.0

### Minor Changes

- 37e825c: A replay of the entry `/versions` can start at a checkpoint, so a document with many versions reads fast. A checkpoint document holds the whole document at one version.
  `replayAt` takes a list of checkpoints as an optional parameter, and it applies only the versions after the nearest one. `isCheckpointVersion` and `nearestCheckpoint` tell a host which checkpoints to make and which versions to load. `checkpointDrift` compares a checkpoint with the versions. `readCheckpoint` checks the stored document.
  
  MINOR: `ReplayProblem` has the new kind `checkpoint`, and a reader that knows each kind must read it. Before 1.0.0, a breaking change is a MINOR.
- 37e825c: The `decide` of the entry `/versions` no longer merges a proposal on an old base in silence. Its second parameter is the head as `{ version, doc }`, and the proposal gives its `base`.
  When the head moved after the base, the result has `rebased`: the base, the head and the words of each change against the head document. The new function `rebaseOf` gives the same mark before the decide. A base that is not a version up to the head gives the new problem `base`.
  
  To move, change `decide(algebra, doc, proposal, keep)` to `decide(algebra, { version, doc }, proposal, keep)`. A document of the type `ProposalDoc` has its `base`.
  
  MINOR: a changed parameter and a new kind of `DecideProblem`. Before 1.0.0, a breaking change is a MINOR.

### Patch Changes

- 16d074f: The entry `/versions` has `mapHistory`. It changes each document of an edit history, for example for a move to another place. The change adds no step of undo, and a clean document stays clean. PATCH: before 1.0.0, a new feature is a PATCH.

## 0.39.9

### Patch Changes

- b9598db: The entry `/query` has a Cypher form of a query with steps along links. `parseCypher` and `printCypher` read and write a small part of openCypher.
  This part has `MATCH` along the links by name, `OPTIONAL MATCH` with one step, `WHERE`, `WITH * WHERE`, `RETURN`, `ORDER BY` and `LIMIT`. Each other part is refused with its place. `checkCypher` checks the names against a catalog, with a span for each check. The problem of a link or a column that does not exist also gives the near names. `parseNamedQuery` and `nearNames` are new exports.
  
  PATCH: new functions and types, and a new value of `QueryNameOperation`. Before 1.0.0, a feature is a PATCH.

## 0.39.8

### Patch Changes

- 8096616: `query/1` in the entry `/query` has `distinct`, the set operations `union`, `union-all`, `intersect` and `except`, and right and full joins. A total can be `median` or `percentile`. The reference evaluator, `compileSqlite` and the SQL form have each part. The pipeline form has `median`, `percentile` and `union-all`, and it refuses the other new parts.
  
  PATCH: new fields, values and types. Each document that passed before gives the same rows. Before 1.0.0, a feature is a PATCH.

## 0.39.7

### Patch Changes

- 1628c56: The entry `/query` has a stored form of a query. `bindQuery` changes each name of a table, a column and a link to the id of its record. `nameQuery` gives the query back with the current names. Thus a rename does not change a stored query.
  
  An item of `joins` can be a step along a link: `{ "of": "p", "via": "beds", "as": "b" }`. `expandQuery` changes each step to the joins of `query/1`. The evaluator, the text forms and `compileSqlite` do not change. `tablesOfCatalog` gives the fields of the tables of a catalog. `bindProgram` and `nameProgram` do the same change for a formula.
  
  The entry also exports `isCellOf`, the check of a value against a column type.
  
  PATCH: new functions and types. A document that the checks took before has the same result. Before 1.0.0, a feature is a PATCH.

## 0.39.6

### Patch Changes

- b4078ca: A query of the entry `/query` follows a `ref` column. A `QueryField` of the type `ref` names its table in the new optional field `table`. A join of the `ref` column with the `_id` of that table reads the columns of the linked row. The checks refuse a join to another table.
  
  `linksOfQuery` and `joinOfLink` give the links of a query and their joins for a form.
  
  PATCH: a new optional field and two new functions. A document that the checks took before has the same result. Before 1.0.0, a feature is a PATCH.
- 72b6de2: The entry `/query` has `compileSqlite`: it gives SQL text for SQLite with parameters. The text has the stored names of a name map that the caller gives. `sqliteCellOf` gives the stored form of a cell, and `readSqliteRows` gives the rows of the evaluator from the rows of SQLite. Each compile makes one span, `coeval.query.compile`, with counts only. PATCH: new functions, and before 1.0.0 a new feature is a PATCH.

## 0.39.5

### Patch Changes

- 6f8f1d9: The new entry `/query` has `query/1`, a query over tables as a JSON document. It has the checks (`checkQuery`), the reference evaluator over rows (`evaluateQuery`), the SQL form (`parseSql`, `printSql`) and the form as an aggregation of MongoDB (`parsePipeline`, `printPipeline`). The caller gives the fields of the tables and the filter language. Each evaluation makes one span with counts only. PATCH: a new entry, and before 1.0.0 a new feature is a PATCH.

## 0.39.4

### Patch Changes

- 9ba5d92: The entry `/versions` has an edit history for undo and redo: `historyOf`, `recordEdit`, `undo`, `redo`, `canUndo`, `canRedo`, `markSaved` and `isDirty`. The history keeps the last 100 documents. The edits of one group in one window of time join into one step. PATCH: a new feature, and before 1.0.0 a new feature is a PATCH.

## 0.39.3

### Patch Changes

- f82814a: The new entry `/versions` keeps document versions and proposals, generic over the change algebra of a document type (D257). It has the replay at a version, the decide, the conflict rule and the checks of the documents.

## 0.39.2

### Patch Changes

- 23e59d8: The syntax kit reads index steps `a[key]`, filter steps `a.*`, names with `-`, call names without case and hexadecimal numbers (D239). Each new field of a profile is optional.

## 0.39.1

An automated dependency update changes the shipped files, so this PATCH ships them.

## 0.39.0

The release train changes the range of `@mark1russell7/collections` to a version outside the old range. The public types name @mark1russell7/collections, so its new version outside the old range can change them.

### Breaking

- The range `^0.11.0` of `@mark1russell7/collections` in `dependencies` does not hold `0.12.0`, so it changes.

## 0.38.3

The message of a join with the option `equal` can give the records (D221).

### Added

- The option `text` of `RecordsJoinOptions`. With `equal`, the message of a fault gives the text of the first record of the key in each fragment. Thus the reader sees which field is different.

## 0.38.2

An option of `joinRecords` joins equal records (D220).

### Added

- The optional fifth parameter of `joinRecords`, with the function `equal`, and its type `RecordsJoinOptions`. A record that is equal to the first record of its key in an earlier fragment joins it. A different record is a fault.

## 0.38.1

The formula kit gets a standard table of operations (D219).

### Added

- `STD_OPS` and its type `StdOps`: an operation for each operator of `STD_SYNTAX`, and `floor`, `concat`, `text` and the lazy `coalesce`. Each one has a signature.

## 0.38.0

The release train changes the range of `@mark1russell7/rigor-generators` to a version outside the old range. The public types name @mark1russell7/rigor-generators, so its new version outside the old range can change them.

### Breaking

- The range `^0.1.8` of `@mark1russell7/rigor-generators` in `dependencies` does not hold `0.2.0`, so it changes.

## 0.37.2

PATCH: new exports of the entry `./layers`. Before 1.0.0, a feature increases PATCH. No export that exists changes.

### Features

- **`joinLayers` of the entry `@mark1russell7/coeval/layers` (D218, L7).** A document can have many fragments, for example one file for each owner. `joinLayers` gives the layers of the one document. A layer of one fragment stays as it is. A layer of two or more fragments goes to `join` of its add-on, which has the new contract `LayerJoiner`. With no add-on, such a layer is the error `layer-twice`: the entry joins no records itself.
- **`joinRecords` and `joinSetting`, the tools of `join` of an add-on (D218).** `joinRecords` puts one list of records of the fragments in sequence. A key that two or more fragments have is a fault, so each record has one fragment. `joinSetting` gives the one value of a setting of the whole layer. A different value in a fragment is a fault.

## 0.37.1

PATCH: a new entry. Before 1.0.0, a feature increases PATCH. The root entry does not change.

### Features

- **The entry `@mark1russell7/coeval/layers` (D217, L6).** A library with one core and many add-ons keeps the records of each add-on as one layer of its document. The entry has the contract `AddOn`, with `schema`, `parse` and `check`. `checkLayers` gives the faults of the name and the form of each layer, then the faults from its add-on. `readLayer` reads the layer of one add-on. The module imports nothing (LAYERS.ALONE).

## 0.37.0

The release train changes the range of `@mark1russell7/collections` to a version outside the old range. The public types name @mark1russell7/collections, so its new version outside the old range can change them.

### Breaking

- The range `^0.10.0` of `@mark1russell7/collections` in `dependencies` does not hold `0.11.0`, so it changes.

## 0.36.1

PATCH: a fix with no export changes.

### Fixes

- **A fold copies a value of any depth (D216).** The copy of a folded result and the test of a fixed name called themselves for each level of the value. At approximately 8,000 levels, they overflowed the stack of the host, and the part did not fold. Thus a host that prepared each level of a deep record copied each level again, and the heap ran out. Both walks keep their own stack. A lit of 100,000 levels folds, and a prepare of each level of its result gives that level, without a copy (PLAN.DEEP).

### Changes of behavior

- **A pure part with a deep value folds.** A plan gives one frozen result for it at each evaluation, as for each other folded part (PLAN.SHARED).
- **A deeply frozen fixed name of any depth fixes (PLAN.FIXED).**

## 0.36.0

MINOR: before `1.0.0`, a breaking change increases MINOR. No export changes. But a caller can see three changes in an open fixed point, thus this release counts as a breaking change.

### Fixes

- **An open fixed point evaluates each plain attribute one time in each round (D213).** A plain attribute that read an approximation kept no value for its round. Thus each reader evaluated it again. In a chain of k such attributes with two readers each, the last level had 2^k evaluations in each round. The plan and the reference tier keep the tentative value of the round, and a later reader in the same round gets it (TREE.CIRCULAR-ONCE).

### Changes of behavior

- **A host evaluator gets fewer calls in an open fixed point.**
- **A later reader in the same round gets the answer of the first evaluation.** A `#CYCLE!` keeps the chain of the first reader.
- **A document that gave `#WORK!` can give a value**, because the evaluations of a round do not grow with the readers.

## 0.35.0

MINOR: before `1.0.0`, a breaking change increases MINOR. Below a kind with scope rules, `DocVisit.names` and `DocVisit.later` are views and not instances of `Set`. A caller that tested them with `instanceof Set` gets another answer, thus this release counts as a breaking change. No export changes.

### Fixes

- **A walk keeps no copy of the names of the scope rules (D201).** In a sequence, each named step got the names of all the steps before it. A nest of binders copied its names at each level. Thus `walk`, `check`, `refsOf`, `attributeGraph` and `typeCheck` took a time and a memory of the square of the size. The check of a sequence of 20000 named steps used more memory than the heap had. After this fix, they are linear in the size of the document, and their answers do not change (STATIC.LINEAR).
- **`freeOf` of the plan and the check C7 of `conforms` read the scope rules one time for each document (D201).** Before, they read a list of names for each part.

### Changes of behavior

- **Below a kind with scope rules, `DocVisit.names` and `DocVisit.later` are views of the type `ReadonlySet<string>` (STATIC.LINEAR).** Each read of their size or of their items makes a new set. The names and their order do not change.
- **After the visit of a document, `has` of its names takes time linear in the count of the binders around it.** At the visit, `has` reads the counts of the walk.

## 0.34.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `attributeGraph` gives a JSON vertex for each node that a reference reads. A caller that read each vertex as an attribute sees new vertices, thus this release counts as a breaking change. No new exports.

### Fixes

- **A read of a node is one edge to the JSON vertex of the node (D204).** R references to a node with A attributes under it gave R × A edges. The time and the memory of `check` are linear in the size of the document after this fix (TREE.GRAPH-JSON).
- **A list keeps its sorted items, and the previous sibling of a child comes from its index (D204).** Before, each read sorted the list again, and each child scanned the list.

### Changes of behavior

- **The graph has a vertex with `json: true` for each node that a reference reads (TREE.GRAPH-JSON).** Its attribute is the empty text, and its name is the place of the node with `null` at the end. A reference reads that vertex, and the vertex reads the attributes of the node.
- **The list of a cycle has no JSON vertex (TREE.GRAPH-JSON).** The issues of `check` keep their places and their reasons.

## 0.33.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `attributeGraph` and `check` no longer read a document past the depth limit of `check`. A caller that read the deep part of the graph sees fewer vertices, thus this release counts as a breaking change. No new exports.

### Fixes

- **The graph of attribute instances keeps the depth limit of `check` (D202).** A deep chain with one reference to a node took memory quadratic in its depth. At approximately 5000 levels `check` gave a `RangeError`, and at 12000 levels it ran out of memory. The time and the memory of `check` are linear in the size after this fix (TREE.GRAPH-DEPTH).

### Changes of behavior

- **A node deeper than the depth limit gets no vertex (TREE.GRAPH-DEPTH).** A read of it has an unknown source. A cycle past the limit gets no `#CYCLE!` from `check`, and the `#DEPTH!` of the first walk stays.

## 0.32.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `typeIssues` gives the problems of a shared term one time, and `typeText` gives at most 4096 characters. No new exports.

### Fixes

- **A walk of types reads a shared term one time for each depth (D200).** A type that shares a term between places took a time that doubled with each level. `fits`, `join`, `member`, `typeFromSchema` and a check of types take a time that grows with the count of terms (TYPE.SHARED). Their answers do not change.

### Changes of behavior

- **`typeIssues` gives the problems of a shared term one time for each depth, at its first place (TYPE.ISSUES).**
- **`typeText` gives at most 4096 characters (TYPE.TEXT).** A longer text ends with `…`. A shorter text does not change.
- **A split of `fits` follows at most 4096 paths into records (TYPE.FITS-PATH).** A type with more paths can then fail to fit.

## 0.31.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The capabilities of a part in the body of `handle` no longer hold the kinds of its clauses. A host or a runner that read them there sees another list, thus this release counts as a breaking change. No export changes.

### Changes of behavior

- **The clause kinds of a handler stay on its frame, not in the capabilities (D198).** The rule `permits` of the host, a read of the root `caps` and the context of an effect show only the capabilities of the host.
- **A context that code makes without a spread gets no clause (HANDLE.KINDS).** Its effects go to the host, and the host checks them by its own capabilities.
- **A list of capabilities that code writes for a part also narrows its clause kinds (HANDLE.NARROW).** A copy of the list counts as a new list.
- **A rule `mask` or `only` of a kind narrows the clause kinds of its own grant, in both tiers (HANDLE.NARROW).** Before, the reference applied the grant after the rule.
- **`check` and `effectsOf` read the clause kinds apart from the capabilities.** A hook of the host then gets the same list in a check and in a run.

## 0.30.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The JSON form of a configuration of the stepper changes, and a record from data with the key `coeval.held` is no longer an error. Two new exports.

### Changes of behavior

- **The stepper keeps its closures and held errors apart from data (D199).** A record from data with the key `coeval.closure` or `coeval.held` is data, as in the plan and the reference (STEPPER.FORGE).
- **A configuration goes through JSON with a codec (STEPPER.DATA).** `JSON.stringify` with no codec gives each closure back as data.

### Added

- `encodeConfiguration` and `decodeConfiguration`: the JSON form of a configuration of the stepper, and the configuration of a form.

## 0.29.0

The release train changes the range of `@mark1russell7/collections` to a version outside the old range. The public types name @mark1russell7/collections, so its new version outside the old range can change them.

### Breaking

- The range `^0.9.11` of `@mark1russell7/collections` in `dependencies` does not hold `0.10.0`, so it changes.

## 0.28.0

MINOR: before `1.0.0`, a breaking change increases MINOR. A long chain of lazy reads gives the values of a plain evaluation, not `#DEPTH!` and not the value of a catch. It is unclear if a host depends on the old results, thus this release counts as a breaking change. No export changes.

### Changes of behavior

- **After an overflow, the schedule demands the nodes of the walk again, deepest first (D196).** A demand that overflows the stack of the host starts the walk of D139. After the walk, each entered node loses its result. Then the schedule demands these nodes in the order in which the walk finished them. Thus each read finds a result, and the stack of the host stays short.
- **A node that catches the overflow gets its real value (D196).** Before, such a node kept the value of its catch, and that value depended on the depth of the stack.
- **The bound of a chain epoch (D196).** A data epoch with an overflow does at most `4V` evaluations for `V` entered nodes, not `3V`.

## 0.27.2

PATCH: before `1.0.0`, a fix or a change with no effect on the public API increases PATCH. No export changes.

### Changes

- **The search of the strongly connected components comes from its home (D192).** `strong()` uses `strongComponentsCompact` of `@mark1russell7/collections`, the second runtime dependency of the core. A test pins the answers of the old copy on 600 seeded graphs, and the new search gives the same answers.

### Fixes

- **The generator and the scope rules (D195).** `generate` gives no own entry to a kind with scope rules. Before, a handle with an own entry read a name that no code binds.
- **The limit of work holds in each tier (D197).** The stepper counts the work of D134 and gives `#WORK!` past `maxWork`. It also finds the standard definition of `ref.resolve`.
- **The state of `stepperNext` (D197).** A configuration from `stepperNext` holds the count of work and the counts of the effects. Thus steps give each effect the address and the index of `stepper`.
- **A kept closure keeps one count of work (D197).** The nodes that its equations make use the count of the evaluation. In `reference`, a node of a tree in a kept closure evaluates.

## 0.27.1

PATCH: before `1.0.0`, a new feature increases PATCH. No export goes, and no behavior changes.

### New features

- **A part in another language (D193).** The new export `boundary(machines)` gives a language with the closed boundary kind `lang`. Its value is `{ language, doc }`, and the host gives the machine of each name. `compose` adds the boundary to a machine. The evaluator prepares the inner document with the named machine, one time for each document object. The boundary is closed: the inner document gets no names, no capabilities and no `self`, and only the result crosses. An unknown name gives `#NAME?`.

## 0.27.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The type `KernelCode` gets the member `"#WORK!"`, and a host with an exhaustive `switch` over it must add the case. An evaluation with more than 200000 points of work gives `#WORK!`. No export goes.

### New features

- **A limit of work for one evaluation (D134).** Each application of a closure of `fn` counts one point. The field `maxWork` of a machine sets the limit, and the default is the new export `WORK_LIMIT`, 200000 points. The point past the limit gives `#WORK!`, with one code, place and reason in each tier.
- **The count of work in a runtime and in compiled code.** A `Runtime` gets the optional field `nested` and the optional method `spend(points)`. A `CompiledEvaluator` gets the optional field `keeps`.

### Changes

- **The order of the tests in `allValues` (D190).** The function tests the errors of the parts before it gives their values. When more than one part fails, `#WORK!` stays the code of the result.

## 0.26.1

PATCH: before `1.0.0`, a fix or a change with no effect on the public API increases PATCH. No export changes, and each seed gives the same numbers.

### Changes

- **The random numbers come from their home (D191).** `random` takes its numbers from `mulberry32` of `@mark1russell7/rigor-generators`, the first runtime dependency of the core. The draws `int`, `chance` and `pick` keep their rules.

## 0.26.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The type `Tier` gets the member `"stepper"`, and a disagreement of `agree` gives a `Tier`. A host with an exhaustive `switch` over `Tier` must add the case. No export goes.

### New features

- **A third tier: the stepper (D158).** `stepper(machine, document, context, options)` evaluates with an explicit stack of data, from a CPS transformation and a defunctionalization of the reference. `stepperStart` and `stepperNext` give one step at a time, and each `Configuration` goes through JSON. The new exports are `stepper`, `stepperStart`, `stepperNext`, `Configuration`, `Frame` and `StepperOptions`.
- **The tier `stepper` of `agree`.** The option `tiers` of `agree` takes `"stepper"`, and the new option `profile` gives its formula profile. The tier is not a default tier.
- **Declared reads of extensions (K54, D154).** The new optional field `extReads` of a formula profile names the roots that each extension reads. Such an extension then counts as pure in the facts.

## 0.25.1

PATCH: before `1.0.0`, a new feature or a fix increases PATCH. The version adds five exports. No export goes, and no type changes.

### New features

- **One value for a whole language (D157).** `defineLanguage(definition)` gives a frozen `Language` with its world, its code and its requirements. `compose(...languages)` merges languages into one machine. The canonical text of the data half is the identity of a language. The new exports are `defineLanguage`, `compose`, `Language`, `LanguageCode` and `LanguageDefinition`.

## 0.25.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The entry `ref.resolve` of `STD_EVALUATORS` is an object, not a function, and `TypeInput` gets two methods. No export goes.

### Changes of behavior

- **The standard evaluator `ref.resolve` compiles its path in `prepare` (D133).** `STD_EVALUATORS["ref.resolve"]` is a compiled evaluator. Its type stays `Evaluator`. A host that calls the entry as a function calls `STD_DEFINITIONS.evaluators["ref.resolve"]`. Each result, error, place and read stays the same.
- **`TypeInput` gets the methods `readOf` and `provenBy` (D147).** The pass gives them. A host that makes its own `TypeInput` must add them.

### New features

- **A test with `proves` narrows a path in `if`, `and` and `or` (D147).** `Signature` gets the optional fields `proves` and `present`. `TypeRule` gets `first`, `usesProofs`, `reads` and `proves`. `PartType` gets `narrow` and `keep`. The new types are `Proof` and `Proven`. A document with a declared effect narrows only its names.
- **A language adds its own verbs to the kinds of other languages (D156).** `WorldPart` gets the optional fields `verbs` and `extends`. The merge adds each entry after each part, thus two languages commute. Piracy, a verb of the kernel, two owners, two entries for one verb and a path without a kind are conflicts. The new type is `VerbEntries`.

## 0.24.1

PATCH: before `1.0.0`, a new feature or a fix increases PATCH. Each change adds an export or an optional field, or corrects a fault. No export goes, and no type changes.

### New features

- **The agreement rule for types (D148).** `agreeTypes(machine, doc, context, options)` evaluates a document and examines that each value agrees with its type. The clauses are `value`, `argument` and `error`. The new exports are `agreeTypes`, `AgreeTypesOptions` and `TypeAgreement`.
- **Guards at the boundaries of types (D149).** `boundariesOf(typing, domains)` gives each place where a part with an imprecise type meets a position that needs a type. The new option `guards` of `prepare`, `evaluate` and `run` takes that list. The default is no list, thus a run without the option does not change. The new exports are `Boundary` and `boundariesOf`. `TypeRule` and `Typed` get the optional field `read`.
- **A map over the documents (D152).** `mapDocs(world, doc, change, options)` changes the documents of a tree from the root to the parts, and it can stop at a node. The new export is the type `DocChange`.
- **A runner for `if` (D153).** `ifRunner(truth)` gives a runner of `if` with the three failures and the order of the parts in one body.
- **A call form is the text of a domain value (D141).** `SyntaxForm` gets the optional field `domain`.
- **A field of data in a syntax form (D177).** `SyntaxForm` gets the optional field `data`. `WORLD_SYNTAX` gets a form for the kind `handle`, thus `print` writes a text for each document of D146.
- **A function evaluator can hold a type rule (D150).** `ruleOf` reads the field `type` of a function, as it reads the field of an object. The field must be a `TypeRule` with a function `synth`.

### Fixes

- **`print` gives an error for a dotted call without field steps (D142).** With `ops: true` and `fields: false`, it wrote `m.p(1)`, and `parse` refused that text.
- **A kept read that reaches a true cycle gives no false `#CYCLE!` (D145).** A node with a real read from the cycle stays on the cycle in each order. A node without one stays outside it.
- **A plain attribute of a node with a circular attribute takes the cell of the host (K244).**
- **`agreeTypes` gives its finding for a bigint or a record with a cycle (K245).** It threw a `TypeError` before.
- **`print` writes a record with the key `type` that is not an envelope as `sub` (K245).** `parse` refused the text that `print` gave before.
- **`factsOf` is 15 to 16 % faster on a tree with an equation (K238).** The walk reads the grant rules one time for each kind. A part with no grant keeps its capabilities with no copy. 0.24.0 read them again for each part.

### Tests and CI

These changes are not in the package. The dev dependencies `rigor-bench` and `rigor-statistics` move to `^0.2.29` and `^0.1.16`.

Speed reads one gate unit for each pair of jobs (D179). Its flip test seeds a real slowdown (D180), and each PR shows its gate line (D181). On a mixed CPU pair, a case takes the verdict of the two jobs only when they agree (D183). A block of the ladder gate gives a PR warning (D182). A group of split test parts above 0.0359 of the test time fails a full CI run (D174).

## 0.24.0

MINOR: before `1.0.0`, a breaking change increases MINOR. The union `CapsRule` gets a member, and a document of the kind `handle` gives a result where it gave an error. No export goes.

### Changes of behavior

- **The union `CapsRule` gets the rule `grant` (D146).** An exhaustive match over the union does not compile until it has the new member.
- **`STD_WORLD` gets the kind `handle` (D146).** In 0.23.0, a document of the kind `handle` gave an error. In 0.24.0, it answers the effects of its body.

### New features

- **Handlers as documents (D146).** The kind `handle` answers the effects of its body with its clauses `do` and `abort`, and its field `return` changes the result. Thus a mock, a log or a retry is a document. A clause has the capabilities of its `handle`, and `pure` still stops a handled effect. A handled effect does not reach the host, thus `check` and `effectsOf` do not give it. The new exports are the type `Clause` and `partGrants`. `RunPart` gets the optional method `handled`, and `DocVisit` gets the optional field `handled`.
- **The faults of a syntax profile (D140).** `checkSyntax(profile)` gives each clash of a syntax profile as a named finding with a place. Each finding is a small document that breaks `parse(print(doc))`.

### Tests and CI

These changes are not in the package. The limit of PLAN.LEAN reads the data spaces of the heap (D171). Both arms of Speed build under one resolved `tsconfig.json` (D168). The ladder starts on each change of the kernel, and two flips show that its report-only gate can block (D164).

## 0.23.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `conforms` gives findings for host code that passed before, and some documents give another error. No export goes.

### Changes of behavior

- **`conforms` examines walkers, the code of a `deref` and the functions of a profile (D137).** In 0.22.0, `conforms` threw for the name of a walker or of the code of a `deref`. It examined `formula.op` and `formula.ext` only for the types in the option `types`. In 0.23.0, the name selects the code, and the default types hold each named function of a profile. Thus host code that passed before can get a finding.
- **The probe `all` of `conforms` keeps the rule ALL of the kernel (D128).** A scenario with a choice of waits runs in up to six orders. The new obligation `parallel` gives a finding when the result, the parts or the effects change with the order. The type `Obligation` gets the member `parallel`.
- **A certain cycle longer than the stack gives `#CYCLE!` (D139).** In 0.22.0, a long ring of nodes overflowed the stack of the host and gave `#DEPTH!`. In 0.23.0, a walk with its own stack finds the cycle at each length. A chain with no cycle keeps its `#DEPTH!`.
- **A kept read closes no false cycle (D136, D143).** In 0.22.0, a closure whose `self` refers to its own node gave `#CYCLE!`. A closure at `f` whose `self` refers to `g`, with a `g` that reads `f`, also gave `#CYCLE!`. In 0.23.0, both give their values. A true cycle gives `#CYCLE!` as before.
- **A failed `parse` gives each issue of a text (D138).** The field `issues` can hold more than one item, at most `MAX_SYNTAX_ISSUES`. The first item is the same issue as before. A valid text runs no recovery code. The new export is `MAX_SYNTAX_ISSUES`.
- **`STD_SYNTAX` has text forms for `record`, `let`, `fn` and `call` (D127).** In 0.22.0, `print` gave `#VALUE!` for these documents, and `parse` gave an issue for these texts. In 0.23.0, they have a text. Each text that parsed before gives the same document. A host that spreads `STD_SYNTAX` and adds an operator that starts with `{`, `}` or `=>`, or the word operator `let`, gets a `TypeError`.
- **The union `AttributeRung` and the list `ATTRIBUTE_RUNGS` get `"forward"` (D126).** An exhaustive match over the union does not compile until it has the new member. `STD_WORLD` gets the kind `tree.quote`.

### New features

- **Higher-order attributes and forwarding (D126).** An equation of `tree.attributes.<name>.higher` gives a document as data. The document evaluates with the node as `self`, as a new node under the node. `TreeContract.forwards` gives an attribute that no other rung answers from a node that an attribute gives. An endless generation gives `#DEPTH!` at `GENERATION_LIMIT` generated documents. The new exports are `documentKey` and `GENERATION_LIMIT`.
- **Text forms in a syntax profile (D127).** The new optional field `constructs` of a `SyntaxProfile` names the kind of each of the four forms. The new export is the type `SyntaxConstructs`.
- **A language compiles its own paths (D129).** A language outside the formula kit compiles a static path one time and reads it through `Runtime`. The new exports are `compilePath`, `resolveCompiled` and the type `CompiledPath`.
- **The laws of the codec of one domain (D130).** `codecLaws(machine, name, options)` examines the laws `samples`, `encode`, `json`, `stable`, `decode` and `roundtrip`. The new exports are `codecLaws`, `CodecFinding`, `CodecLaw`, `CodecLawsOptions` and `CodecProbe`.
- **Certain cycles as issues, with no run (D131).** `checkCycles(target)` gives one issue for each certain cycle of a schedule. Each issue is a cycle that a run reports. The new exports are `checkCycles` and the type `CycleIssue`.
- **A node of a schedule can have its own `self` (D135).** The option `ScheduleOptions.selfOf(id, host)` gives each node its own `self`. Nodes with one document share one plan. `agreeSchedule` gets the option `selves`, and `ScheduleAgreementCounts` gets two fields.
- **A kept read is marked for the schedule (D136).** The new optional member `HostThing.keeping(read)` wraps each kept read that resolves its path.

### Fixes

- **Recovery ends with an empty separator (K226).** In the code of D138 on `main`, `parse` did not end for a profile with `separator: ""` and a text with a call. Recovery ends the read at the second item at one offset. This fault was in no release.
- **Each parameter property is a plain field (D160).** The emitted JavaScript keeps the same members.

### Tests and CI

These changes are not in the package. Each failed test of the measure step turns the step red, and PLAN.LEAN also reads the data spaces of the heap (D161, D162, D170). The gates read a change of the lock file, and a slower reading holds a merge only when the arm hashes differ (D166). A Speed dispatch takes the number of rounds and jobs (K225).

## 0.22.0

MINOR: before `1.0.0`, a breaking change increases MINOR. A deep recursion through closures gives `#DEPTH!` at a lower depth than before. No export goes.

### Changes of behavior

- **A clock for `call` gives one `#DEPTH!` in each tier (D125).** Each application of a closure of `fn` counts one level. An application by `call` and an application by an operation of the host both count. The clock permits `ceil(maxDepth / 4)` levels, thus 250 for the default `maxDepth` of 1000.
  - In 0.21.0, an endless recursion stopped at the stack of the host. It gave `#DEPTH!` with a `RangeError` as its cause, at a place that changed with the tier.
  - In 0.22.0, it gives `#DEPTH!` with the reason "The applications of functions nest deeper than 250 levels." The document that applies the closure gets the place, in each tier.
  - The break: a finite recursion of 251 to approximately 1600 nested applications gave its value in 0.21.0. In 0.22.0, it gives `#DEPTH!`. A host that needs a deeper recursion sets a larger `maxDepth`.
  - The limit comes from one measure. On Node.js 24.21.0 on Windows, the reference tier overflowed the stack of the host after 937 applications, and the plan after 1595.
  - The test FORMULA.CALL-DEPTH runs the reference at twice the default limit with no `RangeError`. Thus a Node.js version with a smaller stack fails that test in CI first.

### New features

- **Attributes with parameters (D124).** The new table `tree.at` of a tree contract gives an attribute with parameters an entry `{ params, equation }`. The new standard step `tree.at` with the fields `attr` and `args` reads an instance of the node. For example, a parent asks for the height of a child at a given width.
  - The equation sees each parameter as a name, for example `names.width`. A missing or an extra argument gives `#VALUE!`.
  - Two arguments share one memo entry only when they are equal by DOC.EQUALS. A host with cells gets one cell for each instance.
  - `check` examines each entry and each step with literal arguments. The graph of attribute instances gives an exact vertex for such a step, with the new field `args`.
  - An entry cannot be `circular` or `collect`. The text syntax has no form for `args`, thus a step with arguments is a document.
  - The new exports are `AtArgs`, `AtEquation`, `AtRule`, `argsKey`, `atArgsOf` and `atRuleOf`.

## 0.21.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `typeFromSchema` gives a narrower type for a schema with more than one of `type`, `anyOf` and `oneOf`. `check` finds more type issues. No export goes.

### Changes of behavior

- **`typeFromSchema` gives the meet of the keywords of a schema (D123).** In 0.20.1, a schema with more than one of `type`, `anyOf` and `oneOf` gave the type of the first keyword, with an issue. This rule came from D28. In 0.21.0, the type is the meet of all the keywords. For example, `{type:"number", anyOf:[{type:"string"}]}` was `number`, and in 0.21.0 it is `never`. Each reading only narrows, and each reading stays sound.
- **A step that reaches nothing in each run is a type issue (D120).** In 0.20.1, some steps gave the type `unknown` with no issue. They are a field step on a kernel base type, a step on a function, and an unknown step on a list. In 0.21.0, `check` gives the issue of a missing field, as for a closed record (TYPE.NO-STEP).
- **The reason of a missing field names a step document by its kind (D121).** In 0.20.1, the reason showed `[object Object]` for a step document. In 0.21.0, it shows the kind in parentheses.

### New features

- **`typeFromSchema` reads local references and `allOf` (D123).** A `$ref` to `#/$defs/<name>` or `#/definitions/<name>` reads that definition of the root schema. A reference to another file, a missing definition and a cycle of references read as `unknown`. The parts of `allOf` add their keywords to the schema.
- **Collection attributes and a registry of names (D122).** A declaration `collect: { unit, combine }` combines the contributions of a subtree. A kind contributes through its equation in `tree.contributes`. The form `collect: "names"` gives a registry from the header name of each node to its node. The new standard step `tree.named` reads the registry. Two nodes with one name give `#VALUE!` at the read of the registry. The new exports are `CollectDeclaration`, `CollectRule` and `collectOf`.
- **A walker holds the type rule of its step (D121).** A walker can hold an optional rule in its field `type`. The check then knows the type of what the walker reaches. A plain function stays a walker. The new export is `WalkTypeInput`.
- **A kind declares the parts that its runner drives (D119).** `KindFacts` gets the optional field `drives`. In a check of a run, a part that `drives` names gets no wait.
- **The hook `facts` gives the effects of a code (D118).** `KindFacts` gets the optional field `effects`. For the verb `eval`, the answer of the hook for the code wins over the contract. `effectsOf`, `check` and `factsOf` use that one declaration.

### Tests and CI

These changes are not in the package. The margin and the noise cap of each case family of the bench come from the A/A records of CI (D117).

## 0.20.1

PATCH: before `1.0.0`, a new feature increases PATCH. The new exports change nothing that exists.

### New features

- **A ladder of steps for each language (D116).** A language declares its steps, from the lowest to the highest, and the step of each construct as data with `stepLadder`. `stepOf` gives the lowest step that a document needs, with the first node that needs it. `checkStep` refuses a document above the highest step that the host accepts, and the refusal names the needed step. The new exports are `StepKey`, `StepLadder`, `StepNeed`, `StepReason`, `StepRefusal`, `StepWalk`, `checkStep`, `isStep`, `stepLadder`, `stepOf` and `stepRank`.

## 0.20.0

MINOR: before `1.0.0`, a breaking change increases MINOR. A node with the cells of a host gets a new key, and the place of such a node is a new array. Circular attributes are a new feature. No export goes.

### Changes of behavior

- **The cells of a host are kept for each node in its scope (D115).** In 0.19.0, the nodes that an equation plan makes had the same place in each document. A host that keeps cells by place thus gave the cell of one document to another, and two cards of one document shared one cell. In 0.20.0, the kit gives each node one key in its scope. The type of `AttributeCell` does not change. A host that keys cells by the identity of `place`, as D108 tells, needs no change.
- **A nested evaluation gets its own cycle marks (D115).** In 0.19.0, a cell compute that evaluated a second document of the same plan could get a false `#CYCLE!`. In 0.20.0, the marks and the tree of a root use the key of the node.
- **The place of a node with host cells is its key (D115).** `placeOf` and the place of an error give an array with the same items as before, but a new array.

### New features

- **Circular attributes (D113).** An attribute that declares `circular: { start, limit }` evaluates its cycle again until no value changes, by the demand algorithm of Magnusson and Hedin. A cycle that is not stable at the limit gives `#CYCLE!`. The default limit is 100 rounds. A cycle with a plain attribute gives `#CYCLE!` as before.
- **`check` and `attributeGraph` know circular cycles (D113).** They accept a certain cycle only when each of its attributes is circular. The new exports are `CircularDeclaration`, `CircularRule`, `CIRCULAR_LIMIT` and `circularOf`. Documents without `circular` evaluate as before.

### Tests and CI

These changes are not in the package. The bench uses `@mark1russell7/rigor-bench` for its runner, its orders, its medians, the A/A noise, the bound and the pooled verdict (D114). Its verdicts are same, faster, slower and cannot decide.

## 0.19.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `check` finds more issues in trees, `encodeValue` can give a different document, and `factsOf` gives other facts for a verb other than `eval`. The type of `WorldIssue.code` gets a second value. No export goes.

### Changes of behavior

- **`check` finds attribute faults of a tree (D106).** In 0.18.0, `check` accepted a read of an attribute that no rung answers, and the run gave `#N/A`. In 0.19.0, `check` gives that `#N/A` at the same place before a run. It also gives `#NAME?` for an attribute named `parent` or `type`, and `#CALC!` for a tree kind of the run side.
- **`check` finds the cycles of attributes (D107).** In 0.18.0, a cycle of tree attributes gave `#CYCLE!` only in a run. In 0.19.0, `check` gives that `#CYCLE!` before a run for each certain cycle, with the same place and reason. A cycle through a lazy branch or an unknown read is not an issue.
- **`encodeValue` uses the codec of the most specific domain (D109).** In 0.18.0, it tried the domains with a codec in the order of their names. Thus a parent with an early name encoded the members of its subdomains. In 0.19.0, it tries the deepest domain first. Names decide only between domains of the same depth. A table where no codec domain has a parent gives the same documents as before.
- **`factsOf` gives the facts of a verb from its own contract (D111).** In 0.18.0, `factsOf` with a verb other than `eval` gave the side and the effects of the `eval` contract. In 0.19.0, it gives the effects that the entry of the verb in `verbEffects` declares. A kind is on the run side for that verb only when its entry declares an effect. A kind without an entry adds nothing, as in `check`.
- **`WorldIssue.code` can be `#TYPE!` (D110).** In 0.18.0, its type was only `"#NOEVAL"`. In 0.19.0, it is `"#NOEVAL" | "#TYPE!"`. Code that gives `issue.code` to the literal type `"#NOEVAL"` does not compile. Calls without the new option give the same issues as before.

### New features

- **`attributeGraph` gives the graph of the attribute instances of a tree (D107).** It gives one vertex for each node and attribute, one edge for each read, the edges with an unknown source, and the certain cycles. `attributeVertexId` gives the id of a vertex.
- **`treeNodeEvaluator({ cell })` takes the memo cells of a host (D108).** A host can keep the cell of each attribute between evaluations of one plan. A change of its store then computes only the attributes whose cells it drops. Without `cell`, the standard code does not change.
- **`checkWorld(machine, verbs, { types: true })` checks each value type of a machine (D110).** In 0.18.0, `check` found a bad value type of a contract, a domain or a signature only at the first document that used it. In 0.19.0, this option finds each bad value type before a document exists. Each bad term gives one `#TYPE!` issue, with its owner and its keys in `at`. A type rule lists what it reads with the new optional field `declared`.
- **`printReads` finds a host value that changed in place (D112).** In 0.18.0, `verifyReads` compared host values by identity, so a value changed in place kept a stale result. In 0.19.0, `printReads` and the `verifyReads` option `prints` find such a change, and give the changed read with `inPlace: true`. `durable` and `schedule` take the option `inPlace`. Without the new options, nothing changes.

### Tests and CI

These changes are not in the package. Each bench record names its mode (K199). The ladder of STATIC.LINEAR also measures the memory of each walk (D105).

## 0.18.0

MINOR: before `1.0.0`, a breaking change increases MINOR. `conforms` tests more members of a domain. Thus a profile that conformed under 0.17.0 can fail. No export goes.

### Changes of behavior

- **`conforms` tests the covers of a machine (D94).** In 0.17.0, `conforms` did not test a cover. In 0.18.0, the new check `cover` tests each covered domain with samples. A sample that no domain of the cover holds is a finding.
- **A domain gives samples of its members (D99).** In 0.17.0, the checks `truth` and `cover` tested `number` only with `1` and `2`. In 0.18.0, they also test `0` and `-1`. Thus a truth or a cover that passed in 0.17.0 can fail.
- **A cause that is a list or a record keeps its items (D100).** In 0.17.0, the cause `{ send: () => 1, code: 7 }` of an exception was the name `cause` in `dropped`. In 0.18.0, `causeParts` holds the record `code`, and `dropped` holds only `cause.send`. This rule applies also to an error value without an exception.
- **A shared list or record decodes as one object (D101).** In 0.17.0, the record `{ code: 7 }` in the fields `a` and `b` gave two term documents. `decodeLog` then gave two copies. In 0.18.0, `a` is the part `record`, and `b` is `{ share: 0 }`. `decodeLog` gives one object. A log of 0.17.0 decodes as two copies, as before.
- **`fits` tries each valid cover of a field (D102).** In 0.17.0, `{a: number}` did not fit `{a: lo} | {a: hi}` when `lo` and `hi` are the second cover of `number`. In 0.18.0, it fits. Thus a check accepts some programs that it refused before.
- **A run gives the host no effect that its parent cannot wait for (D91, RUN.HELD).** In 0.17.0, a host that waits did such an effect, and the run then dropped its result. In 0.18.0, the effect does not reach the host, and it keeps `#CALC!`.

### New features

- **`Obligation` has the new value `cover` (D94).** A switch over the obligations sees a new case.
- **`Domain.samples` is a new optional field (D99).** A merge of two domains that differ only in `samples` is a conflict.
- **`FormulaProfile.extTypes` gives the value type of each own extension (D103).** In 0.17.0, a check with types gave `unknown` to an own extension. In 0.18.0, an entry in `extTypes` gives the declared type. A use that does not fit it gets `#TYPE!`. A profile without `extTypes` gets the same types and issues as before.

### Tests and CI

These changes are not in the package. Each numeric limit of a unit test comes from CI runs (D95, D104). The bench starts each case in its own processes (D98). A ladder measures the slope of STATIC.LINEAR (D97).
