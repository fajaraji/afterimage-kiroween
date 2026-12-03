/**
 * TEST DOUBLE ONLY. An in-memory stand-in for the DynamoDB `Cases` table behind `CaseTablePort`.
 * It is not evidence about DynamoDB.
 *
 * It evaluates exactly the condition expressions the case-state store sends and throws on any other
 * expression, so a test cannot pass because the fake ignored a condition. Like DynamoDB, it refuses
 * expression attribute names or values that the expression does not use. A conditional put is
 * evaluated and applied in one step, as DynamoDB does for a single item.
 */
import type { CaseTableGetInput, CaseTablePort, CaseTablePutInput } from '../ports.js';

export type CaseTableOp = 'getItem' | 'putItem';
export interface CaseTableCall {
  op: CaseTableOp;
  input: Record<string, unknown>;
}

const exactKeys = (o: Record<string, unknown> | undefined, keys: string[]) =>
  Object.keys(o ?? {}).sort().join(',') === [...keys].sort().join(',');

export class FakeCaseTable {
  readonly calls: CaseTableCall[] = [];
  readonly items = new Map<string, Record<string, unknown>>();
  /** Replaces one operation until removed. It may return a value or throw. */
  readonly faults = new Map<CaseTableOp, (input: Record<string, unknown>) => Promise<unknown>>();

  item(pk: string, sk: string): Record<string, unknown> | undefined {
    return this.items.get(`${pk}|${sk}`);
  }

  setItem(item: Record<string, unknown>): void {
    this.items.set(`${item.pk}|${item.sk}`, structuredClone(item));
  }

  private conditionHolds(input: CaseTablePutInput, existing: Record<string, unknown> | undefined): boolean {
    const { ConditionExpression: expr, ExpressionAttributeNames: names, ExpressionAttributeValues: values } = input;
    if (expr === undefined) {
      if (names !== undefined || values !== undefined) throw new Error('FAKE_UNUSED_EXPRESSION_ATTRIBUTES');
      return true;
    }
    if (expr === 'attribute_not_exists(#pk)') {
      if (!exactKeys(names, ['#pk']) || names!['#pk'] !== 'pk' || values !== undefined) throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
      return existing === undefined;
    }
    if (expr === '#version = :version') {
      if (!exactKeys(names, ['#version']) || names!['#version'] !== 'version' || !exactKeys(values, [':version'])) {
        throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
      }
      return existing !== undefined && existing.version === values![':version'];
    }
    if (expr === '#revision = :expected AND #expiresAt > :now') {
      if (!exactKeys(names, ['#revision', '#expiresAt']) || names!['#revision'] !== 'revision' || names!['#expiresAt'] !== 'expiresAt') {
        throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
      }
      if (!exactKeys(values, [':expected', ':now'])) throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
      return (
        existing !== undefined &&
        existing.revision === values![':expected'] &&
        typeof existing.expiresAt === 'number' &&
        existing.expiresAt > (values![':now'] as number)
      );
    }
    throw new Error('FAKE_UNSUPPORTED_CONDITION');
  }

  port(): CaseTablePort {
    return {
      getItem: async (input: CaseTableGetInput) => {
        this.calls.push({ op: 'getItem', input: structuredClone(input) as unknown as Record<string, unknown> });
        const fault = this.faults.get('getItem');
        if (fault) return fault(input as unknown as Record<string, unknown>) as never;
        const item = this.item(input.Key.pk, input.Key.sk);
        return item ? { Item: structuredClone(item) } : {};
      },
      putItem: async (input: CaseTablePutInput) => {
        this.calls.push({ op: 'putItem', input: structuredClone(input) as unknown as Record<string, unknown> });
        const fault = this.faults.get('putItem');
        if (fault) return fault(input as unknown as Record<string, unknown>) as never;
        const item = input.Item as { pk: string; sk: string };
        if (!this.conditionHolds(input, this.item(item.pk, item.sk))) return 'condition-failed';
        this.setItem(input.Item);
        return 'written';
      },
    };
  }
}

export const CASES_TABLE = 'AfterimageDev-Cases-TEST';
