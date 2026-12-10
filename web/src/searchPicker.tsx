import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";

// 搜索框 + 下拉结果的键盘操作，看盘和自动交易的标的搜索共用：
// 打字后 200ms 搜；↓ ↑ 在结果里选（到头了绕回来），Enter 进选中的那个——默认选中代码或名称完全对上的，没有就第一个；
// 结果还没回来（或者还是上一次输入的结果）就按了 Enter：马上搜，回来了直接进；Esc、点到别处就收起。中文输入法选字时的 Enter 不算
export function useSearchPicker<T>({ search, onPick, exact }: { search: (q: string) => Promise<T[]>; onPick: (item: T) => void; exact?: (item: T, q: string) => boolean }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<T[]>([]);
  const [resultsFor, setResultsFor] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const waiting = useRef(false);
  const moved = useRef(false);
  const handlers = useRef({ search, onPick, exact });
  handlers.current = { search, onPick, exact };

  const preferred = (items: T[], q: string) => {
    const index = handlers.current.exact ? items.findIndex((item) => handlers.current.exact?.(item, q)) : -1;
    return index >= 0 ? index : 0;
  };
  const choose = (item: T) => {
    latest.current += 1;
    waiting.current = false;
    setQuery("");
    setResults([]);
    setResultsFor("");
    handlers.current.onPick(item);
  };
  const run = (q: string) => {
    const id = (latest.current += 1);
    handlers.current.search(q)
      .then((items) => {
        if (id !== latest.current) return;
        if (waiting.current && items.length) { choose(items[preferred(items, q)]); return; }
        waiting.current = false;
        moved.current = false;
        setResults(items);
        setResultsFor(q);
        setActive(preferred(items, q));
      })
      .catch(() => {
        if (id !== latest.current) return;
        waiting.current = false;
        setResults([]);
        setResultsFor(q);
      });
  };
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      latest.current += 1;
      waiting.current = false;
      setResults([]);
      setResultsFor("");
      return;
    }
    const timer = window.setTimeout(() => run(q), 200);
    return () => window.clearTimeout(timer);
  }, [query]);
  // 键盘选中的那一条滚到看得见的地方
  useEffect(() => { listRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" }); }, [active, results]);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.length) {
      event.preventDefault();
      setOpen(true);
      moved.current = true;
      setActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const q = query.trim();
      // 结果就是这次输入的（或者已经用方向键选过）：直接进；否则马上搜，回来了再进
      if (results.length && (resultsFor === q || moved.current)) choose(results[Math.min(active, results.length - 1)]);
      else if (q) { waiting.current = true; run(q); }
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  };
  const inputProps = {
    value: query,
    onChange: (event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value); setOpen(true); },
    onKeyDown,
    onFocus: () => setOpen(true),
    onBlur: () => setOpen(false),
  };
  return { results: open ? results : [], active, setActive, choose, inputProps, listRef };
}

// 下拉里的一条：鼠标移上去和键盘选中是同一个高亮；按下鼠标不抢走输入框的焦点
export function PickerOption({ active, onHover, onChoose, children }: { active: boolean; onHover: () => void; onChoose: () => void; children: ReactNode }) {
  return <button type="button" className={active ? "active" : ""} onMouseDown={(event) => event.preventDefault()} onMouseEnter={onHover} onClick={onChoose}>{children}</button>;
}
