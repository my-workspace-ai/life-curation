// 마이그레이션 정적 검사: WHERE 없는 UPDATE·DELETE를 찾는다.
// 운영 DB는 pg_safeupdate 때문에 API 역할로 부른 함수 안에서도 WHERE 없는 UPDATE·DELETE를 거절한다 (20261203000000에서 고친 오류).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const DIR = new URL("../../supabase/migrations/", import.meta.url);
/** 이보다 앞선 파일은 이미 적용해서 고칠 수 없다 */
const FROM = "20261203000000";

interface Token { text: string; line: number }

/** 주석과 문자열을 빼고 낱말로 나눈다. $$ 본문은 함수 코드이므로 나눠서 검사하고 경계는 ; 로 바꾼다 */
function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  let line = 1;
  let i = 0;
  const open: string[] = [];
  const push = (text: string) => out.push({ text, line });
  const skip = (to: number) => { line += sql.slice(i, to).split("\n").length - 1; i = to; };
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", i);
      skip(end < 0 ? sql.length : end);
    } else if (rest.startsWith("/*")) {
      let depth = 0;
      let j = i;
      do {
        if (sql.startsWith("/*", j)) { depth++; j += 2; }
        else if (sql.startsWith("*/", j)) { depth--; j += 2; }
        else j++;
      } while (depth > 0 && j < sql.length);
      skip(j);
    } else if (/^[eE]'/.test(rest)) {
      const m = /^[eE]'(?:[^'\\]|\\[\s\S]|'')*'/.exec(rest);
      push("''");
      skip(i + (m ? m[0].length : rest.length));
    } else if (rest[0] === "'") {
      const m = /^'(?:[^']|'')*'/.exec(rest);
      push("''");
      skip(i + (m ? m[0].length : rest.length));
    } else if (rest[0] === '"') {
      const m = /^"(?:[^"]|"")*"/.exec(rest);
      push(m ? m[0] : '"');
      skip(i + (m ? m[0].length : rest.length));
    } else {
      const tag = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
      const word = /^[\p{L}_][\p{L}\p{N}_$]*/u.exec(rest)?.[0];
      if (tag) {
        if (open[open.length - 1] === tag) open.pop();
        else open.push(tag);
        push(";");
        skip(i + tag.length);
      } else if (word) {
        push(word.toLowerCase());
        skip(i + word.length);
      } else {
        if (!/\s/.test(rest[0])) push(rest[0]);
        skip(i + 1);
      }
    }
  }
  return out;
}

const isName = (t: string | undefined) => t !== undefined && /^([\p{L}_]|")/u.test(t);

/** WHERE 없는 문장의 줄 번호와 종류 */
export function missingWhere(sql: string): string[] {
  const t = tokenize(sql);
  const at = (i: number) => t[i]?.text;
  /** 테이블 이름 다음 위치. 이름이 아니면 -1 */
  const afterTable = (i: number): number => {
    if (at(i) === "only") i++;
    if (!isName(at(i))) return -1;
    i++;
    while (at(i) === "." && isName(at(i + 1))) i += 2;
    return at(i) === "*" ? i + 1 : i;
  };
  const found: string[] = [];
  t.forEach(({ text, line }, i) => {
    let j = -1;
    if (text === "delete" && at(i + 1) === "from") j = afterTable(i + 2);
    else if (text === "update" && at(i - 1) !== "do" && at(i - 1) !== "for") {
      j = afterTable(i + 1);
      if (j >= 0 && at(j) === "as") j++;
      if (j >= 0 && at(j) !== "set" && isName(at(j))) j++;
      // GRANT·트리거 이벤트·FOR NO KEY UPDATE에는 SET이 없다
      if (j < 0 || at(j) !== "set") return;
    } else return;
    if (j < 0) return;
    for (let depth = 0; j < t.length; j++) {
      const w = t[j].text;
      if (w === "(") depth++;
      else if (w === ")" && --depth < 0) break;
      else if (depth > 0) continue;
      else if (w === ";" || w === "loop") break;
      else if (w === "where") return;
    }
    found.push(`${line}: ${text}`);
  });
  return found;
}

test("검사: WHERE 없는 UPDATE·DELETE를 찾는다", () => {
  for (const bad of [
    "update public.a set x = 1;",
    "UPDATE ONLY a AS b SET x = 1",
    'delete from "public"."a";',
    "delete from a using b;",
    "create function f() returns void language sql as $$ update a set x = (select y from b where b.id = 1) $$;\nselect 1 where true;",
    "create function f() returns void language plpgsql as $fn$ begin delete from a; perform 1 from b where true; end $fn$;",
    "with d as (delete from a returning id) select * from d where true;",
    "do $$ begin for r in update a set x = 1 returning id loop update b set y = 1 where id = r.id; end loop; end $$;",
    "insert into a values (1) on conflict (id) do update set x = 1; delete from a -- where true\n;",
    "update a set x = 'where'; ",
    "update a set x = /* where /* b */ true */ 1;",
    "update a set x = E'it\\'s where';",
  ]) assert.equal(missingWhere(bad).length, 1, bad);
});

test("검사: 조건이 있거나 UPDATE·DELETE 문이 아니면 찾지 않는다", () => {
  for (const good of [
    "update a set x = 1 where true;",
    "update public.a b set x = y.z from (select z from c where z > 0) y where b.id = y.id;",
    "delete from a using b where a.id = b.id;",
    "with d as (delete from a where id = 1 returning id) select * from d;",
    "select * from a for update; select * from a for no key update of b skip locked;",
    "select * from a for update of a;",
    "insert into a values (1) on conflict (id) do update set x = 1;",
    "insert into a values (1) on conflict (id) do update set x = excluded.x returning id;",
    "create trigger t before insert or update or delete on a for each row execute function f();",
    "create trigger t after update of x, y on a for each row execute function f();",
    "grant select, update, delete on a to b; revoke update (x) on a from b;",
    "create policy p on a for delete using (true); create policy q on a for update using (true) with check (true);",
    "create table a (b int references c on delete cascade on update set null);",
    "alter table a add foreign key (b) references c (id) on update set default on delete set null;",
    "-- update a set x = 1;\n/* delete from a; */ select 'update a set x = 1; delete from a';",
    "select 'it''s', $$ select 1 $$;",
    "comment on table a is E'delete from a \\' update a set x = 1';",
  ]) assert.deepEqual(missingWhere(good), [], good);
});

test(`${FROM} 이후 마이그레이션에 WHERE 없는 UPDATE·DELETE가 없다`, () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".sql") && f.slice(0, 14) >= FROM).sort();
  assert.ok(files.length >= 8);
  const found = files.flatMap((f) => missingWhere(readFileSync(new URL(f, DIR), "utf8")).map((x) => `${f}:${x}`));
  assert.deepEqual(found, []);
});
