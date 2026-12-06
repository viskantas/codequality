// ESLint rule that measures every function the way `baml codequality` does
// (BoundaryML/baml, crates/baml_compiler2_metrics). It reports each function
// once, with the numbers as JSON in the message, for codequality.mjs to read.
// It never judges: there are no thresholds.
//
//   cognitive   (SonarSource 2017) +1 + nesting for if, loops, switch, catch
//               and ?:; +1 flat for else and else if; +1 per run of like && /
//               || operators; +1 for a labelled break or continue; +1 when the
//               function calls itself. ?. and ?? are free.
//   cyclomatic  (McCabe 1976) 1 + one per if and else if, loop, case past the
//               first, catch, ?:, &&, ||, ?? and ?.
//   nesting     the most branches and loops open at once, callbacks included
//   npath       (Nejmeh 1988) distinct paths; branches in a row multiply,
//               except paths that already returned or threw
//   exits       each return and throw, plus the end when a path reaches it
//   lines       lines holding code
//   params      declared parameters
//
// Callbacks and other functions inside a function get no row of their own, as
// lambdas in BAML: their branches count toward the enclosing function, one
// nesting level deeper, and their returns don't count as its exits. To NPath
// a callback is one path. Functions outside any function (methods, top-level
// functions, and module-level callbacks such as `createSelector(() => ...)`)
// get a row each.

const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const MEMBER_TYPES = new Set([
  "MethodDefinition",
  "TSAbstractMethodDefinition",
  "Property",
  "PropertyDefinition",
  "TSAbstractPropertyDefinition",
]);

export default {
  meta: {
    type: "suggestion",
    docs: { description: "Report cognitive, cyclomatic, nesting, NPath, exits, lines and params for every function." },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode;
    const keys = sourceCode.visitorKeys;
    const seen = new Map(); // name -> times used in this file

    function* children(node) {
      for (const key of keys[node.type] ?? []) {
        const value = node[key];
        if (Array.isArray(value)) {
          for (const child of value) if (child && typeof child.type === "string") yield child;
        } else if (value && typeof value.type === "string") {
          yield value;
        }
      }
    }

    function insideFunction(node) {
      for (let n = node.parent; n; n = n.parent) if (FUNCTION_TYPES.has(n.type)) return true;
      return false;
    }

    // --- cognitive, cyclomatic, nesting, exits: one walk, as BAML's structure.rs
    function structure(fn, selfCall) {
      const out = { decisions: 0, cognitive: 0, nesting: 0, exits: 0 };
      let callbackDepth = 0;

      // A nesting structure: +1 + nesting cognitive; its contents sit one deeper.
      function open(nesting) {
        out.cognitive += 1 + nesting;
        out.nesting = Math.max(out.nesting, nesting + 1);
        return nesting + 1;
      }

      // An if whose own increment the caller counted, then each else if (+1
      // flat) and the final else (+1).
      function ifChain(node, nesting, inner) {
        for (let current = node; ; ) {
          out.decisions += 1;
          visit(current.test, nesting);
          visit(current.consequent, inner);
          const next = current.alternate;
          if (!next) return;
          out.cognitive += 1;
          if (next.type !== "IfStatement") return visit(next, inner);
          current = next;
        }
      }

      function flattenLogical(node, ops, leaves) {
        if (node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||")) {
          flattenLogical(node.left, ops, leaves);
          ops.push(node.operator);
          flattenLogical(node.right, ops, leaves);
        } else {
          leaves.push(node);
        }
      }

      function visitChildren(node, nesting) {
        for (const child of children(node)) visit(child, nesting);
      }

      function visit(node, nesting) {
        if (!node) return;
        switch (node.type) {
          case "IfStatement":
            return ifChain(node, nesting, open(nesting));
          case "ConditionalExpression": {
            out.decisions += 1;
            visit(node.test, nesting);
            const inner = open(nesting);
            visit(node.consequent, inner);
            return visit(node.alternate, inner);
          }
          case "SwitchStatement": {
            out.decisions += Math.max(node.cases.length - 1, 0);
            visit(node.discriminant, nesting);
            const inner = open(nesting);
            for (const c of node.cases) visitChildren(c, inner);
            return;
          }
          case "TryStatement":
            visit(node.block, nesting);
            if (node.handler) {
              out.decisions += 1;
              visit(node.handler.body, open(nesting));
            }
            return visit(node.finalizer, nesting);
          case "ForStatement": {
            out.decisions += 1;
            visit(node.init, nesting);
            visit(node.test, nesting);
            const inner = open(nesting);
            visit(node.update, inner);
            return visit(node.body, inner);
          }
          case "ForInStatement":
          case "ForOfStatement": {
            out.decisions += 1;
            visit(node.right, nesting);
            return visit(node.body, open(nesting));
          }
          case "WhileStatement":
          case "DoWhileStatement": {
            out.decisions += 1;
            visit(node.test, nesting);
            return visit(node.body, open(nesting));
          }
          case "LogicalExpression": {
            if (node.operator === "??") {
              out.decisions += 1;
              return visitChildren(node, nesting);
            }
            const ops = [];
            const leaves = [];
            flattenLogical(node, ops, leaves);
            out.decisions += ops.length;
            out.cognitive += 1 + ops.filter((op, i) => i > 0 && op !== ops[i - 1]).length;
            for (const leaf of leaves) visit(leaf, nesting);
            return;
          }
          case "MemberExpression":
          case "CallExpression":
            if (node.optional) out.decisions += 1; // `?.`
            return visitChildren(node, nesting);
          case "ReturnStatement":
          case "ThrowStatement":
            if (callbackDepth === 0) out.exits += 1;
            return visitChildren(node, nesting);
          case "BreakStatement":
          case "ContinueStatement":
            if (node.label) out.cognitive += 1;
            return;
          case "FunctionDeclaration":
          case "FunctionExpression":
          case "ArrowFunctionExpression":
            // A callback: one level deeper, no increment of its own.
            out.nesting = Math.max(out.nesting, nesting + 1);
            callbackDepth += 1;
            visit(node.body, nesting + 1);
            callbackDepth -= 1;
            return;
          default:
            return visitChildren(node, nesting);
        }
      }

      visit(fn.body, 0);
      if (selfCall) out.cognitive += 1;
      return out;
    }

    // Recursion: a call to the function's own name, or `this.<name>(` in a method.
    function callsItself(fn) {
      const member = MEMBER_TYPES.has(fn.parent.type) && fn.parent.value === fn ? fn.parent : null;
      const own = fn.id?.name ?? (member && !member.computed ? member.key.name : null);
      if (!own) return false;
      const isSelfCall = (node) =>
        node.type === "CallExpression" &&
        (member
          ? node.callee.type === "MemberExpression" && node.callee.object.type === "ThisExpression" && node.callee.property.name === own
          : node.callee.type === "Identifier" && node.callee.name === own);
      const search = (node) => isSelfCall(node) || [...children(node)].some(search);
      return search(fn.body);
    }

    // --- NPath (BigInt: it overflows 64 bits on real code) -------------------
    // Paths through an expression: `a ? b : c` and `a && b` each give two. A
    // callback is one path, as in BAML.
    function expressionPaths(node) {
      if (!node || FUNCTION_TYPES.has(node.type)) return 1n;
      if (node.type === "ConditionalExpression") {
        return expressionPaths(node.test) - 1n + expressionPaths(node.consequent) + expressionPaths(node.alternate);
      }
      if (node.type === "LogicalExpression") {
        return expressionPaths(node.left) + expressionPaths(node.right);
      }
      let paths = 1n;
      for (const child of children(node)) paths *= expressionPaths(child);
      return paths;
    }

    // Extra paths a condition adds: one per `&&`, `||`, `??` or `?:` in it.
    const conditionPaths = (test) => (test ? expressionPaths(test) - 1n : 0n);

    // Nejmeh's NPath multiplies branches in a row, as if every path reached
    // the next statement. A path that returns or throws doesn't, so each
    // statement here counts two kinds of path: those that go on to the next
    // statement (`next`) and those that leave the function (`out`). Only
    // `next` paths multiply with what follows. Without returns this is
    // Nejmeh's count; with them, three guard clauses in a row make 4 paths,
    // not 2 × 2 × 2 = 8.
    const flow = (next, out = 0n) => ({ next, out });
    const NOTHING = flow(1n);

    // `a` then `b`: paths that leave in `a` never reach `b`.
    const sequence = (a, b) => flow(a.next * b.next, a.out + a.next * b.out);
    const alternatives = (...flows) => flow(flows.reduce((s, f) => s + f.next, 0n), flows.reduce((s, f) => s + f.out, 0n));
    const statements = (list) => list.reduce((paths, statement) => sequence(paths, flowOf(statement)), NOTHING);

    function flowOf(node) {
      if (!node) return NOTHING;
      switch (node.type) {
        case "BlockStatement":
        case "StaticBlock":
          return statements(node.body);
        case "ReturnStatement":
        case "ThrowStatement":
          return flow(0n, expressionPaths(node.argument));
        case "IfStatement":
          // `a && b` in a condition adds a path that reaches the next statement.
          return alternatives(flowOf(node.consequent), flowOf(node.alternate), flow(conditionPaths(node.test)));
        case "ForStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForInStatement":
        case "ForOfStatement":
          // The body runs or it doesn't; `break` and `continue` reach the next
          // statement after the loop.
          return alternatives(flowOf(node.body), NOTHING, flow(conditionPaths(node.test)));
        case "SwitchStatement": {
          const cases = node.cases.map((c) => statements(c.consequent));
          const hasDefault = node.cases.some((c) => c.test === null);
          return alternatives(...cases, flow(hasDefault ? 0n : 1n), flow(conditionPaths(node.discriminant)));
        }
        case "TryStatement": {
          const caught = node.handler ? alternatives(flowOf(node.block), flowOf(node.handler.body)) : flowOf(node.block);
          // `finally` runs on every path, whether it goes on or leaves.
          const always = flowOf(node.finalizer).next;
          return flow(caught.next * always, caught.out * always);
        }
        case "LabeledStatement":
          return flowOf(node.body);
        default:
          return flow(expressionPaths(node));
      }
    }

    // --- names ---------------------------------------------------------------
    function keyName(key, computed) {
      if (!key) return "<anonymous>";
      if (!computed && key.type === "Identifier") return key.name;
      if (key.type === "PrivateIdentifier") return `#${key.name}`;
      if (key.type === "Literal") return String(key.value);
      return `[${sourceCode.getText(key)}]`;
    }

    // `const BADGES: Badge[] = ...` is named BADGES, without its type.
    const bindingName = (id) => (id.type === "Identifier" ? id.name : sourceCode.getText(id));

    function enclosingClass(node) {
      for (let n = node.parent; n; n = n.parent) {
        if (n.type === "ClassDeclaration" || n.type === "ClassExpression") return n.id?.name ?? "<class>";
        if (FUNCTION_TYPES.has(n.type)) return null;
      }
      return null;
    }

    // The variable or property a module-level callback helps build:
    // `selectUnits = createSelector(() => ...)`.
    function containerName(node) {
      for (let n = node.parent; n; n = n.parent) {
        if (n.type === "VariableDeclarator") return bindingName(n.id);
        if (MEMBER_TYPES.has(n.type)) {
          const owner = enclosingClass(n);
          const name = keyName(n.key, n.computed);
          return owner ? `${owner}.${name}` : name;
        }
      }
      return null;
    }

    function baseName(fn) {
      const parent = fn.parent;
      if (fn.type === "FunctionDeclaration" && fn.id) return fn.id.name;
      if (MEMBER_TYPES.has(parent.type) && parent.value === fn) {
        const prefix = parent.kind === "get" || parent.kind === "set" ? `${parent.kind} ` : "";
        const owner = enclosingClass(parent);
        const name = keyName(parent.key, parent.computed);
        return owner ? `${owner}.${prefix}${name}` : `${prefix}${name}`;
      }
      if (parent.type === "VariableDeclarator" && parent.init === fn) return bindingName(parent.id);
      if (parent.type === "AssignmentExpression" && parent.right === fn) return sourceCode.getText(parent.left);
      if (fn.id) return fn.id.name;
      const outer = containerName(fn);
      if (parent.type === "CallExpression" && parent.arguments.includes(fn)) {
        const callee = parent.callee.type === "MemberExpression" ? keyName(parent.callee.property, parent.callee.computed) : sourceCode.getText(parent.callee);
        // `on(loadSuccess, (state) => ...)` reads better than `on() #7`.
        const first = parent.arguments[0];
        const subject =
          first !== fn && (first.type === "Identifier" || first.type === "MemberExpression")
            ? sourceCode.getText(first).split(".").at(-1)
            : "";
        return `${outer ? `${outer} › ` : ""}${callee.slice(0, 40)}(${subject.slice(0, 40)})`;
      }
      return `${outer ? `${outer} › ` : ""}<anonymous>`;
    }

    function uniqueName(fn) {
      const name = baseName(fn);
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return count === 1 ? name : `${name} #${count}`;
    }

    function codeLines(fn) {
      const lines = new Set();
      for (const token of sourceCode.getTokens(fn)) {
        for (let line = token.loc.start.line; line <= token.loc.end.line; line++) lines.add(line);
      }
      return lines.size;
    }

    function measure(fn) {
      if (!fn.body) return; // overloads and abstract methods have no body
      if (insideFunction(fn)) return; // counted in the enclosing function
      const name = uniqueName(fn);
      const shape = structure(fn, callsItself(fn));
      const paths = flowOf(fn.body.type === "BlockStatement" ? fn.body : { type: "ReturnStatement", argument: fn.body });
      const owner = MEMBER_TYPES.has(fn.parent.type) && fn.parent.value === fn ? fn.parent : fn;
      const metrics = {
        name,
        line: owner.loc.start.line,
        endLine: fn.loc.end.line,
        cognitive: shape.cognitive,
        cyclomatic: 1 + shape.decisions,
        nesting: shape.nesting,
        npath: (paths.next + paths.out).toString(),
        // An expression body is one exit; a block's end counts when reachable.
        exits: fn.body.type === "BlockStatement" ? shape.exits + (paths.next > 0n ? 1 : 0) : 1,
        lines: codeLines(fn),
        params: fn.params.filter((p) => !(p.type === "Identifier" && p.name === "this")).length,
      };
      context.report({ loc: fn.loc.start, message: JSON.stringify(metrics) });
    }

    return {
      FunctionDeclaration: measure,
      FunctionExpression: measure,
      ArrowFunctionExpression: measure,
    };
  },
};
