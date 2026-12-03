/**
 * TEST DOUBLE ONLY. An in-memory stand-in for the DynamoDB `CustomerAnalytics` table behind
 * `ReplicaTablePort`, holding items in AttributeValue form as the low-level client sends them.
 * It is not evidence about DynamoDB.
 *
 * It evaluates exactly the one condition the replica sends, `attribute_not_exists(#seq) OR #seq < :seq`,
 * and throws on any other expression or on unused or missing names and values, so a test cannot pass
 * because the fake ignored a condition. Like DynamoDB, `<` between two strings compares them by
 * UTF-8 bytes (JavaScript's `<` gives the same order for the ASCII digits used here), and `<` between
 * values of different types is false. A conditional put is evaluated and applied in one step.
 */
import type { AttributeMap, ReplicaPutInput, ReplicaTablePort } from '../ports.js';

const CONDITION = 'attribute_not_exists(#seq) OR #seq < :seq';

const keyOf = (item: AttributeMap) => {
  const pk = item.pk as { S?: unknown } | undefined;
  const sk = item.sk as { S?: unknown } | undefined;
  if (typeof pk?.S !== 'string' || typeof sk?.S !== 'string') throw new Error('FAKE_ITEM_WITHOUT_STRING_KEY');
  return `${pk.S}|${sk.S}`;
};

export class FakeReplicaTable {
  readonly calls: ReplicaPutInput[] = [];
  readonly items = new Map<string, AttributeMap>();
  /** Replaces putItem until removed. It may return a value or throw. */
  fault: ((input: ReplicaPutInput) => Promise<'written' | 'condition-failed'>) | undefined;

  item(pk: string, sk: string): AttributeMap | undefined {
    const item = this.items.get(`${pk}|${sk}`);
    return item === undefined ? undefined : structuredClone(item);
  }

  /** Copy of every stored item, to compare the whole table before and after a delivery. */
  snapshot(): Record<string, AttributeMap> {
    return structuredClone(Object.fromEntries(this.items));
  }

  private conditionHolds(input: ReplicaPutInput, existing: AttributeMap | undefined): boolean {
    const { ConditionExpression: expr, ExpressionAttributeNames: names, ExpressionAttributeValues: values } = input;
    if (expr !== CONDITION) throw new Error('FAKE_UNSUPPORTED_CONDITION');
    if (Object.keys(names ?? {}).join(',') !== '#seq' || typeof names['#seq'] !== 'string') throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
    if (Object.keys(values ?? {}).join(',') !== ':seq') throw new Error('FAKE_BAD_EXPRESSION_ATTRIBUTES');
    const stored = existing?.[names['#seq']] as Record<string, unknown> | undefined;
    if (stored === undefined) return true;
    const incoming = values[':seq'] as Record<string, unknown>;
    return typeof stored.S === 'string' && typeof incoming.S === 'string' && stored.S < incoming.S;
  }

  port(): ReplicaTablePort {
    return {
      putItem: async (input: ReplicaPutInput) => {
        this.calls.push(structuredClone(input));
        if (this.fault) return this.fault(input);
        const key = keyOf(input.Item);
        if (!this.conditionHolds(input, this.items.get(key))) return 'condition-failed';
        this.items.set(key, structuredClone(input.Item));
        return 'written';
      },
    };
  }
}

export const ANALYTICS_TABLE = 'AfterimageDev-CustomerAnalytics-TEST';
