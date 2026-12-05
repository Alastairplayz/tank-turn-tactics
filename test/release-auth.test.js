const DBHandler = require('./db_handler');
const {createUser} = require('../controllers/AuthController');
const {bootstrapAdmin} = require('../config/database');
const {passwordAccepted,canonicalEmail} = require('../libs/identity');
const {take} = require('../libs/rate_limit');
const User = require('../models/UserModel');

DBHandler.setup();

test('administrator bootstrap tolerates concurrent setup and refuses to promote an ordinary identity', async ()=>{
    await Promise.all([bootstrapAdmin('OWNER@example.test','initial-admin-password'),bootstrapAdmin('owner@example.test','initial-admin-password')]);
    expect(await User.countDocuments({})).toBe(1);
    await bootstrapAdmin('Owner@example.test',undefined);
    await createUser('member@example.test','ordinary-member-password');
    await expect(bootstrapAdmin('MEMBER@example.test','another-admin-password')).rejects.toThrow('conflicts');
    expect((await User.findOne({email:'member@example.test'})).admin).toBe(false);
});

test('canonical uniqueness is indexed, new passwords honor bcrypt bytes, and legacy verification accepts existing long input', async ()=>{
    const attempts=await Promise.allSettled([createUser('Player@example.test','player-password-1'),createUser('player@EXAMPLE.test','player-password-2')]);
    expect(attempts.filter(entry=>entry.status==='fulfilled')).toHaveLength(1);
    expect(attempts.find(entry=>entry.status==='rejected').reason.code).toBe(11000);
    expect(canonicalEmail({email:'player@example.test'})).toBeNull();
    expect(passwordAccepted('é'.repeat(36),true)).toBe(true);
    expect(passwordAccepted('é'.repeat(37),true)).toBe(false);
    expect(passwordAccepted('é'.repeat(37))).toBe(true);
});

test('concurrent rate windows enforce a shared limit and reset at a new time window', async ()=>{
    const wave=await Promise.all(Array.from({length:9},()=>take('login-preview','local-network',4,1000,1200)));
    expect(wave.filter(Boolean)).toHaveLength(4);
    expect(await take('login-preview','local-network',4,1000,2200)).toBe(true);
});
