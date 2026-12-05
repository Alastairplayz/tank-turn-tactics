const collation = { locale: 'en', strength: 2 };

function canonicalEmail(value) {
    if (typeof value !== 'string' || value.length > 254) return null;
    const email = value.trim().toLowerCase();
    return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) ? email : null;
}

function passwordAccepted(value, creating = false) {
    if (typeof value !== 'string' || !value || value.length > 4096) return false;
    if (!creating) return true;
    return value.length >= 12 && Buffer.byteLength(value) <= 72 && !value.includes('\0');
}

const registrationEnabled = policy => policy?.registrationEnabled ?? process.env.NODE_ENV !== 'production';
module.exports = { canonicalEmail, passwordAccepted, collation, registrationEnabled };
