const CODE_LENGTH = 6;
const CODE_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CODE_PATTERN = /^[A-Z0-9]{6}$/;
const OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;

function normalizeInvitation(value) {
    if (typeof value !== 'string') return '';
    const reference = value.trim();
    if (OBJECT_ID_PATTERN.test(reference)) return reference.toLowerCase();
    const code = reference.toUpperCase();
    if (/^[a-z0-9]+$/i.test(reference) && CODE_PATTERN.test(code)) return code;
    return '';
}

function invitationUrl(path, value, error) {
    const params = new URLSearchParams();
    const reference = normalizeInvitation(value);
    if (reference) params.set('game', reference);
    if (error) params.set('error', error);
    const query = params.toString();
    return query ? path + '?' + query : path;
}

module.exports = { CODE_LENGTH, CODE_ALPHABET, CODE_PATTERN, OBJECT_ID_PATTERN, normalizeInvitation, invitationUrl };
