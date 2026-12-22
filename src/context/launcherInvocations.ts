import path from 'node:path'
import ts from 'typescript'

const unknown = Symbol('unresolved static value')
const packageDirectory = Symbol('launcher package working directory')
type Value = string | number | boolean | null | undefined | typeof unknown | typeof packageDirectory | Value[] | Map<string, Value>
type Frame = Map<string, Value>
type Platform = 'win32' | 'linux' | 'darwin'

export interface LauncherInvocation {
  cwd: string
  argv: string[]
  line: number
}

const safeWord = /^[\w./:@=+-]+(?![\s\S])/
const safeDirectory = /^(?:[\w.-]+\/)*[\w.-]+(?![\s\S])/
const nodeName = (node: ts.Node): string | undefined =>
  ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined

function strings(value: Value): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function containedCwd(base: string, value: Value): string | undefined {
  if (value === undefined || value === '.' || value === packageDirectory) return base
  if (typeof value !== 'string') return undefined
  const relative = value.replace(/^\.\//, '')
  if (!safeDirectory.test(relative) || relative.split('/').some(part => part === '..' || part === '.')) return undefined
  return path.posix.join(base, relative)
}

/** Bounded AST witness for local launcher calls. Models literals and a small set of
 * pure argv operations. No module imports, JS execution, shell interpretation or
 * ambient configuration reads are performed. */
export function discoverLauncherInvocations(
  source: ts.SourceFile, launcher: string, cwd: string, argv: string[]
): LauncherInvocation[] {
  const functions = new Map<string, ts.FunctionDeclaration>()
  const subprocess = new Set<string>()
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) functions.set(statement.name.text, statement)
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        !['node:child_process', 'child_process'].includes(statement.moduleSpecifier.text)) continue
    const binding = statement.importClause?.namedBindings
    if (!binding || !ts.isNamedImports(binding)) continue
    for (const spec of binding.elements) {
      if ((spec.propertyName ?? spec.name).text === 'spawnSync') subprocess.add(spec.name.text)
    }
  }

  function analyze(platform: Platform): LauncherInvocation[] {
    let steps = 0
    let cwdKnown = true
    const limit = 5000
    const result: LauncherInvocation[] = []
    const active = new Set<string>()
    const invalid = new WeakSet<object>()
    const globals: Frame = new Map()
    const processValue = new Map<string, Value>([
      ['argv', ['node', `/${launcher}`, ...argv]], ['platform', platform],
    ])
    const usesBuiltinProcess = (frame: Frame) => !frame.has('process') && !globals.has('process')

    function usable(value: Value): boolean {
      return typeof value !== 'object' || value === null || !invalid.has(value)
    }

    function lookup(frame: Frame, name: string): Value {
      const value = frame.has(name) ? frame.get(name) : globals.has(name) ? globals.get(name) : name === 'process' ? processValue : unknown
      return usable(value) ? value : unknown
    }

    function observeSpawn(node: ts.CallExpression, args: Value[]): void {
      if (!cwdKnown) return
      const [program, command, options] = args
      if (!usable(command) || !usable(options) || !strings(command) || command.length > 64 ||
          (options !== undefined && !(options instanceof Map))) return
      if (options instanceof Map && options.get('shell') !== undefined && options.get('shell') !== false) return
      let tokens: string[]
      if (program === 'npm') tokens = command
      else if (platform === 'win32' && program === 'cmd.exe' && command.length === 4 &&
          command[0] === '/d' && command[1] === '/s' && command[2] === '/c' && command[3].startsWith('npm ')) {
        tokens = command[3].slice(4).split(' ')
      } else return
      if (!tokens.length || !tokens.every(token => safeWord.test(token))) return
      const directory = containedCwd(cwd, options instanceof Map ? options.get('cwd') : options)
      if (directory !== undefined) {
        result.push({ cwd: directory, argv: tokens, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
      }
    }

    function arrayValues(nodes: readonly ts.Expression[], frame: Frame, pure: boolean): Value {
      if (nodes.length > 128) return unknown
      const values: Value[] = []
      for (const node of nodes) {
        if (!ts.isSpreadElement(node)) {
          values.push(evidence(node, frame, pure))
          continue
        }
        const expanded = evidence(node.expression, frame, pure)
        if (!Array.isArray(expanded) || !usable(expanded)) return unknown
        values.push(...expanded)
        if (values.length > 128) return unknown
      }
      return values
    }

    function pureCallback(callback: ts.Expression | undefined, value: Value, frame: Frame): Value {
      if (!callback || !ts.isArrowFunction(callback) || ts.isBlock(callback.body) || callback.parameters.length !== 1 ||
          !ts.isIdentifier(callback.parameters[0].name)) return unknown
      const local = new Map(frame)
      local.set(callback.parameters[0].name.text, value)
      return evidence(callback.body, local, true)
    }

    function call(node: ts.CallExpression, frame: Frame, pure: boolean): Value {
      const evaluated = arrayValues(node.arguments, frame, pure)
      if (!Array.isArray(evaluated)) return unknown
      const args: Value[] = evaluated
      function taintArguments(): void {
        if (pure) return
        for (const argument of args) if (Array.isArray(argument) || argument instanceof Map) invalid.add(argument)
      }
      if (ts.isPropertyAccessExpression(node.expression)) {
        const { expression, name } = node.expression
        if (ts.isIdentifier(expression) && expression.text === 'process' && usesBuiltinProcess(frame) &&
            name.text === 'cwd' && !args.length) return cwdKnown ? packageDirectory : unknown
        const receiver = evidence(expression, frame, pure)
        if (!pure && receiver === processValue && name.text === 'chdir') {
          cwdKnown = false
          return unknown
        }
        if (!usable(receiver)) return unknown
        if (typeof receiver === 'string' && name.text === 'endsWith' && typeof args[0] === 'string') return receiver.endsWith(args[0])
        if (typeof receiver === 'string' && name.text === 'replace' && node.arguments[0] && ts.isRegularExpressionLiteral(node.arguments[0]) &&
            node.arguments[0].text === '/\\\\/g' && args[1] === '/') return receiver.replaceAll('\\', '/')
        if (!Array.isArray(receiver)) {
          if (!pure && receiver instanceof Map) invalid.add(receiver)
          taintArguments()
          return unknown
        }
        if (name.text === 'slice' && args.length === 1 && typeof args[0] === 'number') return receiver.slice(args[0])
        if (name.text === 'join' && args[0] === ' ' && strings(receiver) && receiver.every(word => safeWord.test(word))) return receiver.join(' ')
        if (name.text === 'map') return receiver.map(value => pureCallback(node.arguments[0], value, frame))
        if (name.text === 'find') {
          for (const value of receiver) {
            const match = pureCallback(node.arguments[0], value, frame)
            if (match === unknown) return unknown
            if (match === true) return value
          }
          return undefined
        }
        if (!pure) invalid.add(receiver)
        return unknown
      }
      if (!pure && ts.isIdentifier(node.expression)) {
        const name = node.expression.text
        if (!frame.has(name) && !globals.has(name)) {
          if (subprocess.has(name)) {
            observeSpawn(node, args)
            return unknown
          }
          const definition = functions.get(name)
          if (definition?.body && !active.has(name) && active.size < 8) {
            const local: Frame = new Map()
            definition.parameters.forEach((param, i) => bind(param.name, args[i], local))
            active.add(name)
            const completion = walk(definition.body.statements, local)
            active.delete(name)
            return completion?.value ?? unknown
          }
        }
      }
      taintArguments()
      return unknown
    }

    function builtinProperty(node: ts.Expression, name: string, container?: string): boolean {
      if (!ts.isPropertyAccessExpression(node) || node.name.text !== name) return false
      const receiver = node.expression
      return container ? builtinProperty(receiver, container)
        : ts.isIdentifier(receiver) && receiver.text === 'process'
    }

    function invalidateTarget(node: ts.Expression, frame: Frame): void {
      if (ts.isIdentifier(node)) {
        if (frame.has(node.text)) frame.set(node.text, unknown)
        else globals.set(node.text, unknown)
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const object = evidence(node.expression, frame, true)
        if (Array.isArray(object) || object instanceof Map) invalid.add(object)
      }
    }

    function evidence(node: ts.Expression, frame: Frame, pure = false): Value {
      if (++steps > limit) return unknown
      if (ts.isStringLiteralLike(node)) return node.text.length <= 512 ? node.text : unknown
      if (ts.isNumericLiteral(node)) return Number(node.text)
      if (node.kind === ts.SyntaxKind.TrueKeyword) return true
      if (node.kind === ts.SyntaxKind.FalseKeyword) return false
      if (node.kind === ts.SyntaxKind.NullKeyword) return null
      if (ts.isIdentifier(node)) return lookup(frame, node.text)
      if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
        return evidence(node.expression, frame, pure)
      }
      if (ts.isArrayLiteralExpression(node)) return arrayValues(node.elements, frame, pure)
      if (ts.isObjectLiteralExpression(node)) {
        const entries = new Map<string, Value>()
        for (const prop of node.properties) {
          if (ts.isSpreadAssignment(prop)) {
            const spread = evidence(prop.expression, frame, pure)
            if (!(spread instanceof Map) || !usable(spread)) return unknown
            for (const [key, value] of spread) entries.set(key, value)
          } else if (ts.isPropertyAssignment(prop)) {
            const name = nodeName(prop.name)
            if (name === undefined) return unknown
            entries.set(name, evidence(prop.initializer, frame, pure))
          } else if (ts.isShorthandPropertyAssignment(prop)) entries.set(prop.name.text, lookup(frame, prop.name.text))
          else return unknown
        }
        return entries
      }
      if (ts.isPropertyAccessExpression(node)) {
        const object = evidence(node.expression, frame, pure)
        return object instanceof Map && usable(object) ? object.get(node.name.text) : unknown
      }
      if (ts.isElementAccessExpression(node)) {
        const object = evidence(node.expression, frame, pure)
        const key = evidence(node.argumentExpression, frame, pure)
        return Array.isArray(object) && usable(object) && typeof key === 'number' ? object[key] : unknown
      }
      if (ts.isTemplateExpression(node)) {
        let text = node.head.text
        for (const span of node.templateSpans) {
          const part = evidence(span.expression, frame, pure)
          if (typeof part !== 'string' && typeof part !== 'number') return unknown
          text += part + span.literal.text
          if (text.length > 512) return unknown
        }
        return text
      }
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        const value = evidence(node.operand, frame, pure)
        return value === unknown ? unknown : !value
      }
      if (ts.isConditionalExpression(node)) {
        const condition = evidence(node.condition, frame, pure)
        return condition === unknown ? unknown : evidence(condition ? node.whenTrue : node.whenFalse, frame, pure)
      }
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind
        if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
          if (!pure) invalidateTarget(node.left, frame)
          return unknown
        }
        // Recognize the conventional Windows npm forwarding form only.
        if (operator === ts.SyntaxKind.QuestionQuestionToken && builtinProperty(node.left, 'ComSpec', 'env') &&
            ts.isStringLiteral(node.right) && node.right.text === 'cmd.exe' && usesBuiltinProcess(frame)) return 'cmd.exe'
        const left = evidence(node.left, frame, pure)
        if (left === unknown) return unknown
        if (operator === ts.SyntaxKind.QuestionQuestionToken) return left ?? evidence(node.right, frame, pure)
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return left && evidence(node.right, frame, pure)
        if (operator !== ts.SyntaxKind.EqualsEqualsEqualsToken && operator !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return unknown
        const right = evidence(node.right, frame, pure)
        if (right === unknown) return unknown
        return operator === ts.SyntaxKind.EqualsEqualsEqualsToken ? left === right : left !== right
      }
      return ts.isCallExpression(node) ? call(node, frame, pure) : unknown
    }

    function bind(name: ts.BindingName, value: Value, frame: Frame): void {
      if (ts.isIdentifier(name)) frame.set(name.text, value)
      else if (ts.isArrayBindingPattern(name)) name.elements.forEach((entry, i) => {
        if (ts.isBindingElement(entry)) bind(entry.name,
          Array.isArray(value) ? entry.dotDotDotToken ? value.slice(i) : value[i] : unknown, frame)
      })
    }

    function onlyFailureBranch(node: ts.IfStatement): boolean {
      if (node.elseStatement) return false
      const branch = ts.isBlock(node.thenStatement)
        ? node.thenStatement.statements.length === 1 ? node.thenStatement.statements[0] : undefined
        : node.thenStatement
      if (!branch) return false
      if (ts.isThrowStatement(branch)) return true
      const condition = node.expression
      return ts.isReturnStatement(branch) && !!branch.expression && ts.isIdentifier(branch.expression) &&
        ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
        ts.isIdentifier(condition.left) && condition.left.text === branch.expression.text &&
        ts.isNumericLiteral(condition.right) && Number(condition.right.text) === 0
    }

    function walk(statements: readonly ts.Statement[], frame: Frame): { value: Value } | undefined {
      for (const node of statements) {
        if (++steps > limit) return { value: unknown }
        if (ts.isVariableStatement(node)) {
          for (const entry of node.declarationList.declarations) {
            bind(entry.name, entry.initializer ? evidence(entry.initializer, frame) : undefined, frame)
          }
        } else if (ts.isExpressionStatement(node)) {
          const expression = node.expression
          if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
            if (!builtinProperty(expression.left, 'exitCode') || !usesBuiltinProcess(frame)) return { value: unknown }
            evidence(expression.right, frame)
          } else evidence(expression, frame)
        } else if (ts.isReturnStatement(node)) {
          return { value: node.expression ? evidence(node.expression, frame) : undefined }
        } else if (ts.isThrowStatement(node)) {
          return { value: unknown }
        } else if (ts.isIfStatement(node)) {
          const condition = evidence(node.expression, frame)
          if (condition !== unknown) {
            const selected = condition ? node.thenStatement : node.elseStatement
            const completion = selected && walk(ts.isBlock(selected) ? selected.statements : [selected], frame)
            if (completion) return completion
          } else if (!onlyFailureBranch(node)) return { value: unknown }
        } else if (ts.isTryStatement(node)) {
          const completion = walk(node.tryBlock.statements, frame)
          if (node.finallyBlock) walk(node.finallyBlock.statements, frame)
          if (completion) return completion
        } else if (!ts.isFunctionDeclaration(node) && !ts.isImportDeclaration(node) &&
                   !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node) && !ts.isExportDeclaration(node) &&
                   !ts.isEmptyStatement(node)) {
          return { value: unknown }
        }
      }
      return undefined
    }

    walk(source.statements, globals)
    if (steps > limit) throw new Error('Launcher command attribution exceeded its bounded AST budget.')
    return result
  }

  // A platform-specific command is only admitted if both supported platform
  // branches corroborate the same argv and working directory.
  const posix = analyze('linux')
  const key = (entry: LauncherInvocation) => JSON.stringify([entry.cwd, entry.argv])
  const windows = new Set(analyze('win32').map(key))
  const mac = new Set(analyze('darwin').map(key))
  return posix.filter(entry => windows.has(key(entry)) && mac.has(key(entry)))
}
