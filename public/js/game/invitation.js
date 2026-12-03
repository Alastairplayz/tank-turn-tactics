const invitation = document.querySelector('.game-invitation');
const codeInput = invitation.querySelector('.invite-code');
const copyStatus = invitation.querySelector('.copy-status');
const inviteLink = new URL(invitation.dataset.invitationPath, window.location.origin).href;

async function copyInvitation(value) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            return true;
        } catch (error) {
            // Some browsers restrict clipboard writes; try the selection fallback.
        }
    }

    const input = document.createElement('textarea');
    input.value = value;
    input.readOnly = true;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    invitation.appendChild(input);
    input.select();
    try {
        return document.execCommand('copy');
    } catch (error) {
        return false;
    } finally {
        input.remove();
    }
}

invitation.querySelectorAll('[data-copy]').forEach(button => {
    button.addEventListener('click', async () => {
        const isCode = button.dataset.copy === 'code';
        const value = isCode ? codeInput.value : inviteLink;
        if (await copyInvitation(value)) {
            copyStatus.textContent = isCode ? 'Game code copied.' : 'Invitation link copied.';
        } else {
            window.prompt(isCode ? 'Copy this game code' : 'Copy this invitation link', value);
        }
        button.focus();
    });
});
