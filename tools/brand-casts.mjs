import { relative } from "node:path";
import ts from "typescript";

export const BRAND_HOME = "src/core/document/validated.ts";
export const BRAND_PRODUCER = "src/core/migrate.ts";

const MAX_DEPTH = 6;
const LEAF_FLAGS = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.EnumLike | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Void |
  ts.TypeFlags.Undefined | ts.TypeFlags.Null;

const repoPath = (repo, fileName) => relative(repo, fileName).split("\\").join("/");

const inBrandHome = (repo, decls) => (decls ?? []).some((d) => repoPath(repo, d.getSourceFile().fileName) === BRAND_HOME);

function isBrandProperty(repo, prop) {
  return inBrandHome(repo, (prop.declarations ?? []).filter((d) => d.name && ts.isComputedPropertyName(d.name)));
}

function fromLibraryFile(program, sf) {
  return program.isSourceFileDefaultLibrary(sf) || program.isSourceFileFromExternalLibrary(sf) || /[\\/]node_modules[\\/]/.test(sf.fileName);
}

function fromLibrary(program, type) {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const decls = symbol?.declarations ?? [];
  return decls.length > 0 && decls.every((d) => fromLibraryFile(program, d.getSourceFile()));
}

export function brandChecker(program, repo) {
  const checker = program.getTypeChecker();

  function carries(type, depth, seen, deepNever) {
    if (!type || depth > MAX_DEPTH || seen.has(type)) return false;
    if (type.flags & ts.TypeFlags.Never) return depth === 0 || deepNever;
    if (type.flags & ts.TypeFlags.UniqueESSymbol) return inBrandHome(repo, type.getSymbol()?.declarations);
    if (type.flags & LEAF_FLAGS) return false;
    seen.add(type);
    let found = false;
    if (type.isUnion() || type.isIntersection()) {
      found = type.types.some((t) => carries(t, depth, seen, deepNever));
    } else if (type.flags & ts.TypeFlags.TypeParameter) {
      found = carries(checker.getBaseConstraintOfType(type), depth, seen, deepNever);
    } else if (type.flags & ts.TypeFlags.Object) {
      const next = (t) => carries(t, depth + 1, seen, deepNever);
      found = checker.getPropertiesOfType(type).some((p) => isBrandProperty(repo, p));
      const args = type.objectFlags & ts.ObjectFlags.Reference ? checker.getTypeArguments(type) : (type.aliasTypeArguments ?? []);
      if (!found) found = args.some(next);
      if (!found && !fromLibrary(program, type)) {
        found = checker.getPropertiesOfType(type).some((p) => next(checker.getTypeOfSymbol(p))) ||
          checker.getSignaturesOfType(type, ts.SignatureKind.Call).some((s) => next(s.getReturnType())) ||
          checker.getSignaturesOfType(type, ts.SignatureKind.Construct).some((s) => next(s.getReturnType())) ||
          checker.getIndexInfosOfType(type).some((i) => next(i.type));
      }
    }
    seen.delete(type);
    return found;
  }

  function remembered(deepNever) {
    const known = new Map();
    return (type) => {
      if (!known.has(type)) known.set(type, carries(type, 0, new Set(), deepNever));
      return known.get(type);
    };
  }

  return {
    checker,
    carriesBrand: remembered(false),
    suppliesBrand: remembered(true)
  };
}

function isAmbient(node) {
  const sf = node.getSourceFile();
  if (sf.isDeclarationFile) return true;
  for (let n = node; n; n = n.parent) {
    if (ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return true;
  }
  return false;
}

const MEMBER_SIGNATURE = (node) => ts.isMethodSignature(node) || ts.isPropertySignature(node) || ts.isCallSignatureDeclaration(node) ||
  ts.isConstructSignatureDeclaration(node) || ts.isIndexSignatureDeclaration(node);

export function brandForgeries(program, repo, files) {
  const { checker, carriesBrand, suppliesBrand } = brandChecker(program, repo);
  const out = [];
  const typeOf = (node) => checker.getTypeAtLocation(node);
  const signatureForges = (call) => {
    const sig = checker.getResolvedSignature(call);
    const decl = sig?.getDeclaration();
    if (!sig || !decl || fromLibraryFile(program, decl.getSourceFile())) return false;
    const declared = checker.getSignatureFromDeclaration(decl);
    if (!declared || sig === declared) return false;
    const predicate = checker.getTypePredicateOfSignature(sig);
    const declaredPredicate = checker.getTypePredicateOfSignature(declared);
    const introduced = (predicate?.type && carriesBrand(predicate.type) && !(declaredPredicate?.type && carriesBrand(declaredPredicate.type))) ||
      (carriesBrand(sig.getReturnType()) && !carriesBrand(declared.getReturnType()));
    if (!introduced) return false;
    const given = [...call.arguments];
    if (ts.isPropertyAccessExpression(call.expression) || ts.isElementAccessExpression(call.expression)) given.push(call.expression.expression);
    return !given.some((a) => suppliesBrand(typeOf(a)));
  };
  const holdsVoid = (t, depth = 0) => {
    if (!t || depth > MAX_DEPTH) return false;
    if (t.flags & ts.TypeFlags.Void) return true;
    if (t.flags & ts.TypeFlags.TypeParameter) return holdsVoid(checker.getBaseConstraintOfType(t), depth + 1);
    return (t.isUnion() || t.isIntersection()) && t.types.some((m) => holdsVoid(m, depth + 1));
  };
  const narrowsBranded = (predicate) => {
    const name = predicate.parameterName;
    const param = ts.isIdentifier(name) ? predicate.parent.parameters?.find((p) => ts.isIdentifier(p.name) && p.name.text === name.text) : null;
    if (!param) return false;
    const from = typeOf(param);
    return carriesBrand(from) && !holdsVoid(from) && checker.isTypeAssignableTo(checker.getNonNullableType(from), checker.getTypeFromTypeNode(predicate.type));
  };
  const isNever = (t) => !!(t.flags & ts.TypeFlags.Never);
  const neverContainer = (target) => (target.isUnion() ? target.types : [target]).some((t) =>
    !!(t.flags & ts.TypeFlags.Object) && !!(t.objectFlags & ts.ObjectFlags.Reference) && fromLibrary(program, t) && checker.getTypeArguments(t).some(isNever));
  const inCast = (node) => {
    for (let n = node; n; n = n.parent) if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) return true;
    return false;
  };
  const memberType = (node) => {
    const key = ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isStringLiteral(node.argumentExpression) || ts.isNumericLiteral(node.argumentExpression) ? node.argumentExpression.text : null;
    const prop = key === null ? null : checker.getPropertyOfType(checker.getApparentType(typeOf(node.expression)), key);
    return prop ? checker.getTypeOfSymbol(prop) : null;
  };
  const neverOut = (node) => {
    if (!isNever(typeOf(node))) return false;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const declared = memberType(node);
      return !!declared && isNever(declared);
    }
    const decl = ts.isCallExpression(node) ? checker.getResolvedSignature(node)?.getDeclaration() : null;
    return !!decl && inCast(decl);
  };
  for (const sf of program.getSourceFiles()) {
    const path = repoPath(repo, sf.fileName);
    if (!files.has(path) || path === BRAND_PRODUCER) continue;
    const report = (node, what) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      out.push({ path, line: line + 1, what });
    };
    const declaredType = (node) => (node.type ? checker.getTypeFromTypeNode(node.type) : null);
    const visit = (node) => {
      if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        const target = checker.getTypeFromTypeNode(node.type);
        const source = typeOf(node.expression);
        const present = checker.getNonNullableType(source);
        if ((carriesBrand(target) || neverContainer(target)) && !isNever(source) &&
          (holdsVoid(source) || isNever(present) || !checker.isTypeAssignableTo(present, target))) {
          report(node, "a type assertion to the validated document brand or to never");
        }
      } else if (ts.isTypePredicateNode(node) && node.type && carriesBrand(checker.getTypeFromTypeNode(node.type)) && !narrowsBranded(node)) {
        report(node, "a type predicate to the validated document brand or to never");
      } else if (ts.isCallExpression(node) && signatureForges(node)) {
        report(node, "a generic call that returns the validated document brand or never from no branded input");
      } else if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) && neverOut(node)) {
        report(node, "a value of type never taken out of a value that is not never");
      } else if (MEMBER_SIGNATURE(node) && isAmbient(node) && node.type && carriesBrand(declaredType(node))) {
        report(node, "an ambient member that yields the validated document brand");
      } else if (ts.isFunctionLike(node) && !ts.isFunctionTypeNode(node) && !ts.isConstructorTypeNode(node) && !MEMBER_SIGNATURE(node) &&
        !node.body && node.type && carriesBrand(checker.getTypeFromTypeNode(node.type))) {
        report(node, "a function signature with no body that returns the validated document brand");
      } else if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.type && (isAmbient(node) || node.exclamationToken) &&
        !(path === BRAND_HOME && ts.isTypeOperatorNode(node.type) && node.type.operator === ts.SyntaxKind.UniqueKeyword) &&
        carriesBrand(checker.getTypeFromTypeNode(node.type))) {
        report(node, "an ambient or definitely-assigned declaration of the validated document brand");
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return out;
}
