/**
 * @pagetap/core 纯函数回归。
 *
 *   npm run test -w @pagetap/core
 */
import {
  dayName, timeStamp, safeHost, newId, truncate,
  getFlagValue, hasFlag, htmlToText, extractImageUrls, previewJson,
  deepFind, deepCollect,
  skewedRandom, withLongTail, randomBetween, resolveRange, resolveLength,
  parseHumanCount, keywordSnippet,
} from '../src/index.js';

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const ts = new Date(2026, 11, 25, 9, 5, 3, 7).getTime();
check('dayName 补零', dayName(ts) === '2026-12-25', dayName(ts));
check('timeStamp 文件名安全', timeStamp(ts) === '2026-12-25T09-05-03-007', timeStamp(ts));
check('dayName 默认当前时间', /^\d{4}-\d{2}-\d{2}$/.test(dayName()));
check('timeStamp 默认当前时间', /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}$/.test(timeStamp()));

check('safeHost 去端口与路径', safeHost('https://api.example.com:8443/v1?x=1') === 'api.example.com');
check('safeHost 非法 URL', safeHost('not a url') === 'unknown');
check('safeHost 过滤非法字符', safeHost('http://a_b.example.com/') === 'a_b.example.com');
check('safeHost 空值', safeHost(undefined) === 'unknown');

check('newId 唯一', newId() !== newId());
check('newId 前缀', newId('cmd-').startsWith('cmd-'));
check('newId 形态', /^[0-9a-f-]{36}$/i.test(newId()) || /^[0-9a-z]+-[0-9a-z]+$/i.test(newId()));

check('truncate 短串原样', truncate('hello', 10) === 'hello');
check('truncate 超长截断', truncate('abcdef', 3) === 'abc...');
check('truncate 空值', truncate(null) === '');
check('truncate 默认长度', truncate('x'.repeat(200)).length === 113);

// CLI 参数纯解析
check('getFlagValue 取值与 fallback',
  getFlagValue(['--topic', '123'], 'topic') === '123' &&
  getFlagValue(['--topic'], 'topic', '默认') === '默认' &&
  getFlagValue(['--topic', '--force'], 'topic', '默认') === '默认');
check('hasFlag 布尔开关',
  hasFlag(['--force', '--out', 'x'], 'force') && !hasFlag(['--out', 'x'], 'force'));

// HTML 纯文本与图片地址提取
check('htmlToText 剥标签、解实体、压空白',
  htmlToText('<p>a<br>b&nbsp;&amp;&lt;c&gt; &#65;   d</p>') === 'a b &<c> A d');
check('extractImageUrls 补全协议、滤 data:、保序',
  JSON.stringify(extractImageUrls(
    '<img src="//cdn.example.com/1.png"><img src="data:image/png;base64,AA"><img src="https://x.com/2.jpg">',
  )) === JSON.stringify(['https://cdn.example.com/1.png', 'https://x.com/2.jpg']));

// JSON 预览截断
const previewed = previewJson({ text: 'x'.repeat(300), arr: [1, 2, 3], deep: { a: { b: { c: { d: 1 } } } } }) as {
  text: string; arr: number[]; deep: { a: unknown };
};
check('previewJson 长字符串标注原长', previewed.text === 'x'.repeat(220) + '…(300)');
check('previewJson 数组只留前 2 项', previewed.arr.length === 2 && previewed.arr[0] === 1);
check('previewJson 超深折叠', JSON.stringify(previewed.deep) === '{"a":{"b":{"c":"{…}"}}}');
check('previewJson 纯函数不改入参',
  (() => { const src = { a: 'x'.repeat(300) }; previewJson(src); return src.a.length === 300; })());

// JSON 深搜
const tree = {
  entities: {
    questions: { '312': { id: '312', title: 'Q1', nested: { deep: { note: 'x' } } } },
  },
  list: [{ id: '1' }, { id: '2', title: 'two' }],
};
check('deepFind 找到嵌套对象',
  deepFind<{ title?: string }>(tree, (o) => o.id === '312')?.title === 'Q1');
check('deepFind 找不到返回 null', deepFind(tree, (o) => o.id === 'nope') === null);
check('deepFind 遍历数组元素',
  deepFind<{ title?: string }>(tree, (o) => o.id === '2')?.title === 'two');
check('deepFind 返回 DFS 首个命中',
  deepFind<{ id?: unknown }>(tree, (o) => typeof o.id === 'string')?.id === '312');
check('deepFind 尊重 maxDepth',
  deepFind(tree, (o) => o.id === '312', { maxDepth: 2 }) === null);
check('deepFind 谓词只对普通对象生效（数组不进谓词）',
  deepFind({ a: [1, { hit: true }] }, (o) => Array.isArray(o)) === null);
check('deepCollect 按 DFS 顺序返回全部命中',
  deepCollect<{ id?: unknown }>(tree, (o) => typeof o.id === 'string').map((o) => o.id).join(',') === '312,1,2');
check('deepCollect 尊重 maxHits',
  deepCollect(tree, (o) => typeof o.id === 'string', { maxHits: 2 }).length === 2);
check('deepCollect maxHits<=0 返回空数组', deepCollect(tree, () => true, { maxHits: 0 }).length === 0);
check('deepCollect 不修改入参',
  JSON.stringify(tree) === '{"entities":{"questions":{"312":{"id":"312","title":"Q1","nested":{"deep":{"note":"x"}}}}},"list":[{"id":"1"},{"id":"2","title":"two"}]}');

// 随机与区间解析
check('skewedRandom 落在区间内',
  Array.from({ length: 50 }, () => skewedRandom(10, 20)).every((v) => v >= 10 && v <= 20));
check('withLongTail chance=0 恒返回 base', withLongTail(42, 0) === 42);
check('randomBetween 支持反向区间',
  Array.from({ length: 50 }, () => randomBetween(5, -5)).every((v) => v >= -5 && v <= 5));
check('resolveRange 固定值与区间',
  resolveRange(7) === 7 && (() => { const v = resolveRange([3, 9]); return v >= 3 && v <= 9; })());
check('resolveLength 支持 px / vh / 区间',
  resolveLength('50vh', 800) === 400 &&
  resolveLength(120, 800) === 120 &&
  (() => { const v = resolveLength(['10px', '20px'], 800); return v >= 10 && v <= 20; })());

// 文本数字/关键词工具
check('parseHumanCount 数字/K/万',
  parseHumanCount('赞同 1.2K') === 1200 && parseHumanCount('3万') === 30000 && parseHumanCount('123') === 123);
check('parseHumanCount 无数字返回 0', parseHumanCount('暂无') === 0);
check('keywordSnippet 命中词完整保留并两端省略', (() => {
  const s = keywordSnippet('aaaaaaaaaa 关键词 bbbbbbbbbb cccccccccc', '关键词', 6);
  return s.includes('关键词') && s.startsWith('…') && s.endsWith('…');
})());
check('keywordSnippet 无命中截头部', keywordSnippet('abcdef', 'zzz', 3) === 'abc…');

console.log(`结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
