import assert from "node:assert/strict";
import test from "node:test";
import { playbook, suggestRules } from "../server/domain/playbook.mjs";

const rule = (id, text, keywords = []) => ({ id, text, why: "", keywords, position: id, archived: false, createdAt: 0 });
const round = (id, netCny, entryTime) => ({ id, name: "ZEC", direction: "SHORT", netCny, entryTime, exitTime: entryTime + 1 });

test("心得里出现规则的提示词，就提示可能违反了这条（不区分大小写，停用的不提示）", () => {
  const rules = [rule(1, "没有信号K不入场", ["信号k", "提前"]), rule(2, "不扛单", ["扛单"]), { ...rule(3, "停用的", ["提前"]), archived: true }];
  assert.deepEqual(suggestRules("又是没等信号K就提前进了", rules), [1]);
  assert.deepEqual(suggestRules("加保证金扛单", rules), [2]);
  assert.deepEqual(suggestRules("", rules), []);
});

test("经验库：每条规则的违反次数、合计、最近的原话；做对 / 做错 × 赚 / 亏；和上一个周期比", () => {
  const rules = [rule(1, "没有信号K不入场"), rule(2, "不扛单"), rule(3, "不留隔夜单")];
  const rounds = [round("a", 30, 100), round("b", -20, 200), round("c", -50, 300), round("d", 10, 400), round("e", -5, 500), round("f", 8, 600)];
  const reviews = {
    a: { rules: [1], note: "提前进的，赚了是运气", reviewedAt: 1 },
    b: { rules: [1], note: "  又提前了  ", reviewedAt: 1 },
    c: { rules: [1, 2], note: "", reviewedAt: 1 },
    d: { rules: [], note: "按计划", reviewedAt: 1 },
    e: { rules: [], note: "", reviewedAt: 1 },
    // f 没复盘：不进任何统计
  };
  const previous = [round("p", -1, 10)];
  const result = playbook({ rounds, previous, reviews: { ...reviews, p: { rules: [1], reviewedAt: 1 } }, rules });
  assert.equal(result.reviewed, 5);
  assert.equal(result.total, 6);
  const first = result.rules[0];
  assert.equal(first.id, 1);
  assert.equal(first.count, 3);
  assert.equal(first.net, -40);
  assert.equal(first.last, 300);
  assert.equal(first.previousCount, 1);
  // 上一个周期没复盘过：不做对比
  assert.equal(playbook({ rounds, previous: [round("q", 1, 5)], reviews, rules }).rules[0].previousCount, null);
  // 原话按时间从新到旧，空心得跳过，前后空白去掉
  assert.deepEqual(first.quotes.map((quote) => quote.note), ["又提前了", "提前进的，赚了是运气"]);
  assert.equal(result.rules.find((item) => item.id === 3).count, 0);
  // 做错 = 违反了至少一条
  assert.equal(result.wrong.count, 3);
  assert.equal(result.wrong.win.count, 1);
  assert.equal(result.wrong.win.net, 30);
  assert.equal(result.wrong.loss.count, 2);
  assert.equal(result.right.win.count, 1);
  assert.equal(result.right.loss.count, 1);
});
