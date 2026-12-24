import assert from 'node:assert/strict';
import { test } from 'node:test';

import { extractAuthLink } from '../../../worker/src/mail_ai_processing/extract_link.ts';

test('oracle-style verify link', () => {
  const body = 'Verify your account: https://signup.cloud.oracle.com/verify?token=test-oracle-link-7010 thanks';
  assert.equal(
    extractAuthLink('Verify your Oracle Cloud account', body),
    'https://signup.cloud.oracle.com/verify?token=test-oracle-link-7010');
});

test('html button link with anchor text', () => {
  const html = '<p>Welcome</p><a href="https://example.com/activate?token=abc12345">Activate account</a>';
  assert.equal(extractAuthLink('Welcome', html), 'https://example.com/activate?token=abc12345');
});

test('chinese registration link', () => {
  const body = '请点击链接完成注册 https://example.com/register/confirm?code=xyz98765';
  assert.equal(extractAuthLink('注册确认', body), 'https://example.com/register/confirm?code=xyz98765');
});

test('marketing mail has no auth link', () => {
  const body = 'Sale! https://shop.example.com/sale unsubscribe https://shop.example.com/unsubscribe?token=abc123';
  assert.equal(extractAuthLink('Big sale', body), null);
});

test('homepage link in verify mail does not qualify', () => {
  assert.equal(extractAuthLink('Verify your email', 'Visit https://example.com/ for help'), null);
});

test('trailing punctuation trimmed, amp decoded', () => {
  const body = '(https://example.com/verify?a=1&amp;token=zz123456).';
  assert.equal(extractAuthLink('Verify', body), 'https://example.com/verify?a=1&token=zz123456');
});

test('forum invite link with chinese subject', () => {
  const body = 'Please verify / activate your account: Accept invite <https://linux.do/invites/abc123XYZ> https://linux.do/invites/abc123XYZ';
  assert.equal(extractAuthLink('system 邀请您加入 linux.do', body), 'https://linux.do/invites/abc123XYZ');
});

test('static asset logo in verify mail is not auth link', () => {
  const html = '<img src="https://www.gstatic.com/apps/signup/resources/gemini-wordmark-2026.svg"> 验证您的电子邮件地址，请输入此验证码：123456';
  assert.equal(extractAuthLink('验证您的电子邮件地址', html), null);
});
