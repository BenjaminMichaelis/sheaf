import { defineRule } from "@oxlint/plugins";

import type { ESTree, SourceCode } from "@oxlint/plugins";

const JUSTIFICATION = /(?:^|[^\p{L}\p{N}_])NOT-LOADING\s*:\s*\S/u;

/** Text that may sit between a justification comment and the button it covers: JSX braces, parens, whitespace. */
const BETWEEN_COMMENT_AND_BUTTON = /^[\s{}()]*$/u;

/** Local names bound to MUI's Button in this file. */
function muiButtonNames(program: ESTree.Program): Set<string> {
  const names = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    const source = statement.source.value;
    for (const specifier of statement.specifiers) {
      if (source === "@mui/material" && specifier.type === "ImportSpecifier") {
        const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value;
        if (imported === "Button" && specifier.importKind !== "type") names.add(specifier.local.name);
      }
      if (source === "@mui/material/Button" && specifier.type === "ImportDefaultSpecifier") {
        names.add(specifier.local.name);
      }
    }
  }
  return names;
}

function attribute(opening: ESTree.JSXOpeningElement, name: string): ESTree.JSXAttribute | null {
  for (const item of opening.attributes) {
    if (item.type === "JSXAttribute" && item.name.type === "JSXIdentifier" && item.name.name === name) return item;
  }
  return null;
}

function attributeExpression(item: ESTree.JSXAttribute | null): ESTree.Expression | null {
  if (item?.value?.type !== "JSXExpressionContainer") return null;
  const expression = item.value.expression;
  return expression.type === "JSXEmptyExpression" ? null : expression;
}

function normalized(sourceCode: SourceCode, node: ESTree.Node): string {
  return sourceCode.getText(node).replaceAll(/\s+/gu, "");
}

/** `disabled={a || b}` is disabled by `a` and by `b`, so a label that switches on either is a busy label. */
function disablingTerms(sourceCode: SourceCode, expression: ESTree.Expression): Set<string> {
  const terms = new Set<string>([normalized(sourceCode, expression)]);
  const pending: ESTree.Expression[] = [expression];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current?.type === "LogicalExpression" && current.operator === "||") {
      pending.push(current.left, current.right);
      terms.add(normalized(sourceCode, current.left));
      terms.add(normalized(sourceCode, current.right));
    }
  }
  return terms;
}

function isProgressElement(node: ESTree.Node): boolean {
  return (
    node.type === "JSXElement" &&
    node.openingElement.name.type === "JSXIdentifier" &&
    node.openingElement.name.name === "CircularProgress"
  );
}

/** A spinner placed by hand inside the button, directly or behind a condition. */
function containsProgress(node: ESTree.Node): boolean {
  if (isProgressElement(node)) return true;
  if (node.type === "JSXExpressionContainer") return containsProgress(node.expression);
  if (node.type === "ConditionalExpression") return containsProgress(node.consequent) || containsProgress(node.alternate);
  if (node.type === "LogicalExpression") return containsProgress(node.right);
  if (node.type === "JSXFragment") return node.children.some(containsProgress);
  return false;
}

function hasJustification(sourceCode: SourceCode, element: ESTree.JSXElement): boolean {
  return sourceCode.getAllComments().some(
    (comment) =>
      comment.end <= element.start &&
      JUSTIFICATION.test(comment.value) &&
      BETWEEN_COMMENT_AND_BUTTON.test(sourceCode.text.slice(comment.end, element.start)),
  );
}

/**
 * Require MUI Button's `loading` prop instead of a hand-made busy state: a label that switches on the same condition
 * that disables the button, or a CircularProgress placed inside it. A button whose switching label is not a busy state
 * (a cooldown, a finished "Sent") says why in a `NOT-LOADING:` comment directly before it.
 */
export const preferButtonLoadingRule = defineRule({
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Require MUI Button's `loading` prop instead of a label or spinner that switches on the button's disabled condition.",
    },
    messages: {
      busyLabel:
        "This label switches on the condition that disables the button. Use `loading={…}` (mui.com/material-ui/api/button/#button-prop-loading), which disables it and shows the spinner. If this is not a busy state, say why in a `NOT-LOADING:` comment directly before the button.",
      manualSpinner:
        "This button draws its own CircularProgress. Use `loading={…}` (mui.com/material-ui/api/button/#button-prop-loading). If this is not a busy state, say why in a `NOT-LOADING:` comment directly before the button.",
    },
  },
  createOnce(context) {
    let buttons = new Set<string>();

    return {
      Program(node) {
        buttons = muiButtonNames(node);
      },
      JSXElement(node) {
        const opening = node.openingElement;
        if (opening.name.type !== "JSXIdentifier" || !buttons.has(opening.name.name)) return;
        if (attribute(opening, "loading") !== null) return;

        const sourceCode = context.sourceCode;
        const spinner = node.children.find(containsProgress);
        const disabled = attributeExpression(attribute(opening, "disabled"));
        const terms = disabled === null ? null : disablingTerms(sourceCode, disabled);
        const busyLabel =
          terms === null
            ? undefined
            : node.children.find(
                (child) =>
                  child.type === "JSXExpressionContainer" &&
                  child.expression.type === "ConditionalExpression" &&
                  terms.has(normalized(sourceCode, child.expression.test)),
              );

        if (spinner === undefined && busyLabel === undefined) return;
        if (hasJustification(sourceCode, node)) return;

        context.report({ node: opening, messageId: busyLabel === undefined ? "manualSpinner" : "busyLabel" });
      },
    };
  },
});
