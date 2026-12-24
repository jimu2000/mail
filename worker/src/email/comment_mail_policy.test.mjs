import assert from "node:assert/strict";
import test from "node:test";

import { commentMailSource } from "./comment_mail_policy.ts";

test("real GitHub comment sender pushes", () => {
    assert.equal(commentMailSource("someone <notifications@github.com>"), "GitHub");
    assert.equal(commentMailSource("notifications@github.com"), "GitHub");
});

test("CodeRabbit marketing mail is silent", () => {
    assert.equal(commentMailSource("The CodeRabbit Team <hello@coderabbit.ai>"), null);
});

test("lookalike and other GitHub senders are silent", () => {
    assert.equal(commentMailSource("x <notifications@github.com.evil.example>"), null);
    assert.equal(commentMailSource("GitHub <noreply@github.com>"), null);
    assert.equal(commentMailSource("x <notifications@evil-github.com>"), null);
});

test("real YouTube comment senders push, marketing does not", () => {
    assert.equal(commentMailSource("YouTube <noreply@youtube.com>"), "YouTube");
    assert.equal(commentMailSource("YouTube <no-reply@youtube.com>"), "YouTube");
    assert.equal(commentMailSource("YouTube <hello@youtube.com>"), null);
});
