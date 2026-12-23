import assert from "node:assert/strict";
import { test } from "bun:test";
import { matchingLoginCode } from "../shared/login-code.ts";

const login = "https://claude.ai/oauth/authorize?code=true&client_id=x&state=abc_1-2";

test("accepts only the complete answer to this sign-in", () => {
  assert.equal(matchingLoginCode(" the-code#abc_1-2\n", login), "the-code#abc_1-2");
  const callback = "https://platform.claude.com/oauth/code/callback?code=the-code&state=abc_1-2";
  assert.equal(matchingLoginCode(callback, login), callback);
});

test("ignores anything else a clipboard may hold", () => {
  for (const text of ["", "the-code", "#abc_1-2", "the-code#other", "a#abc_1-2#b", "two words#abc_1-2", login, "https://example.com/?code=x&state=other"]) {
    assert.equal(matchingLoginCode(text, login), null, text);
  }
});
