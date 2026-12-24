import DOMPurify from 'dompurify';
import { stripOverlayCss } from './remote-content-policy';

// Form controls are forbidden on top of DOMPurify's defaults: this helper
// renders announcements and sent-mail bodies (including quoted attacker
// mail, and other users' sent mail in the admin SendBox), where a retained
// <form action="https://attacker.example"> is a credential-phishing form
// inside the trusted app origin.
// 'style' too: DOMPurify strips the HTML element by default but keeps an
// SVG <style>, whose @import/background would fetch remote CSS and restyle
// the host page from inside an announcement or sent-mail preview.
const FORBID_TAGS = ['form', 'input', 'button', 'select', 'textarea', 'dialog', 'style'];

export const sanitizeHtml = (html) => {
    const clean = DOMPurify.sanitize(typeof html === 'string' ? html : '', { FORBID_TAGS });
    return stripOverlayCss(clean);
};
