// 经验库：把每次复盘写下的心得，沉淀成你自己的交易规则。
// 复盘时勾选「这笔违反了哪条规则」，规则下面就会攒起：违反了几次、这些交易一共亏了多少、你当时写的原话。
// 「做对 / 做错」只看过程（有没有违反自己的规则），和这笔赚没赚钱分开看——做错却赚了钱的是运气单。

const QUOTES_PER_RULE = 3;

const sumNet = (rounds) => rounds.reduce((total, round) => total + round.netCny, 0);
const group = (rounds) => ({ count: rounds.length, net: sumNet(rounds), avg: rounds.length ? sumNet(rounds) / rounds.length : null });

// 写心得时的提示：心得里出现了规则的关键词，就把这条规则标成「可能违反」。只是提示，勾不勾由你决定
export const suggestRules = (note, rules) => {
  const text = String(note || "").toLowerCase();
  if (!text.trim()) return [];
  return rules.filter((rule) => !rule.archived && rule.keywords.some((word) => word && text.includes(word.toLowerCase()))).map((rule) => rule.id);
};

// rounds：当前范围内的回合；previous：上一个同样长度的范围（用来看「比之前少犯了吗」），没有就传 null
export const playbook = ({ rounds, previous = null, reviews, rules }) => {
  const reviewOf = (round) => reviews[round.id];
  const reviewed = rounds.filter((round) => reviewOf(round)?.reviewedAt);
  const brokenIds = (round) => reviewOf(round)?.rules || [];
  const wrong = reviewed.filter((round) => brokenIds(round).length);
  const right = reviewed.filter((round) => !brokenIds(round).length);
  const split = (items) => ({ win: group(items.filter((round) => round.netCny > 0)), loss: group(items.filter((round) => round.netCny <= 0)) });
  // 上一个周期一笔都没复盘过，「比之前多 / 少」就没有意义，不比
  const previousReviewed = previous ? previous.filter((round) => reviewOf(round)?.reviewedAt).length : 0;
  const countIn = (items, ruleId) => items.filter((round) => reviewOf(round)?.reviewedAt && brokenIds(round).includes(ruleId)).length;

  const ruleRows = rules.map((rule) => {
    const hits = reviewed.filter((round) => brokenIds(round).includes(rule.id)).sort((left, right) => right.entryTime - left.entryTime);
    return {
      ...rule,
      ...group(hits),
      previousCount: previousReviewed ? countIn(previous, rule.id) : null,
      last: hits[0]?.entryTime || null,
      roundIds: hits.map((round) => round.id),
      quotes: hits.filter((round) => reviewOf(round).note?.trim()).slice(0, QUOTES_PER_RULE).map((round) => ({
        roundId: round.id, name: round.name, direction: round.direction, entryTime: round.entryTime, netCny: round.netCny, note: reviewOf(round).note.trim(),
      })),
    };
  });
  // 在用的规则在前、按违反次数排；停用的放最后
  ruleRows.sort((left, right) => left.archived - right.archived || right.count - left.count || left.position - right.position);

  return {
    reviewed: reviewed.length,
    total: rounds.length,
    previousReviewed,
    right: { ...group(right), ...split(right) },
    wrong: { ...group(wrong), ...split(wrong) },
    rules: ruleRows,
  };
};
