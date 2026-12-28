// messages render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report, waitFor } from './helpers/harness.mjs';
import { bootDom, buttonByText, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { MESSAGES_IDS, MESSAGE_ATTACHMENT, MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_ATTACHMENT, MESSAGE_CONVERSATION_INACTIVE, MESSAGE_FROM_DOC, MESSAGE_FROM_ME, MESSAGE_RECIPIENTS, MESSAGING_DOCTOR } from './helpers/fixtures/messages.mjs';
import { CLIN_ADMIN, NURSE } from './helpers/fixtures/staff.mjs';
import { installAiVoiceMedia, voiceJobRoutes } from './helpers/fixtures/voice.mjs';

await check('messages page renders two-column chat, marks read, and sends inline with attachments', async () => {
  const calls = [];
  const readCalls = [];
  const sentMessages = [];
  const sentAttachments = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/messages/conversations/u9/read',
      response: () => {
        readCalls.push('u9');
        return { status: 200, ok: true, body: { updated: 1 } };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/messages/attachments',
      response: ({ formData }) => {
        sentAttachments.push(formData);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-attachment',
            subject: null,
            body: String(formData.get('body') || ''),
            attachment: {
              ...MESSAGE_ATTACHMENT,
              filename: formData.get('file').name,
              content_type: 'text/plain',
              size_bytes: 15,
            },
            created_at: '2026-12-24T10:15:00Z',
            updated_at: '2026-12-24T10:15:00Z',
          },
        };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/messages',
      response: ({ body }) => {
        sentMessages.push(body);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-sent',
            sender_id: 'u2',
            sender_display_name: 'Cal Admin',
            recipient_id: body.recipient_id,
            recipient_display_name: 'Doc Sender',
            subject: body.subject ?? null,
            body: body.body,
            attachment: null,
            created_at: '2026-12-24T10:12:00Z',
            updated_at: '2026-12-24T10:12:00Z',
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_ATTACHMENT],
      total: 3,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: [MESSAGE_FROM_ME, MESSAGE_FROM_DOC],
        total: 2,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle(30);

  const nav = textOf(document.getElementById('site-nav'));
  assertContains(nav, 'Messages', 'admin nav item missing');
  assert(nav.indexOf('Messages') < nav.indexOf('Staff Management'), 'Messages must sit before Staff Management');

  // Removed legacy inbox/sent/count header/profile surfaces.
  assert(!document.getElementById('messages-count'), 'message count header must be removed');
  assert(!document.getElementById('messages-unread'), 'unread header text must be removed');
  assert(!document.getElementById('messages-inbox-tab'), 'Inbox tab must be removed');
  assert(!document.getElementById('messages-sent-tab'), 'Sent tab must be removed');
  assert(!document.getElementById('messages-profile'), 'permanent profile column must be removed');
  assert(document.getElementById('messages-heading'), 'Chats heading missing');
  assertContains(textOf(document.getElementById('messages-detail')), 'Select a chat', 'empty detail state missing');

  const region = document.getElementById('messages-region');
  const rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 3, 'all colleague chats must render even without messages');
  assertContains(textOf(rows[0]), 'Doc Sender', 'conversation name missing');
  assertContains(textOf(rows[0]), 'Please review the rota for next week.', 'latest incoming preview missing');
  assertContains(textOf(rows[0]), '1', 'unread count indicator missing');
  const listAvatar = rows[0].querySelector('.avatar');
  assert(listAvatar && listAvatar.classList.contains('avatar--photo'), 'conversation list must render staff portraits');
  assertContains(textOf(rows[1]), 'You:', 'outgoing preview must use You prefix');
  assertContains(textOf(rows[1]), 'Attachment', 'attachment-only preview label missing');
  assertContains(textOf(rows[1]), 'notes.txt', 'attachment-only preview filename missing');
  assertContains(textOf(rows[2]), 'Admin Person', 'empty colleague chat missing from the list');
  assertContains(textOf(rows[2]), 'No messages yet', 'empty chat preview missing');
  assert(document.getElementById('messages-load-more'), 'conversation pagination control missing');
  await document.getElementById('messages-load-more').dispatch('click');
  await settle();
  assert(
    calls.some((call) => call.url.includes('/messages/conversations') && call.url.includes('offset=2')),
    'conversation pagination request missing',
  );

  await region.querySelector('.conversation-row').dispatch('click');
  await settle(30);
  assertEqualLocal(readCalls.length, 1, 'opening a conversation must clear incoming unread messages');
  const detail = document.getElementById('messages-detail');
  assertContains(textOf(detail), 'Doc Sender', 'conversation header name missing');
  assertContains(textOf(detail), 'Doctor', 'conversation header role missing');
  assert(document.getElementById('message-contact-info'), 'contact info button missing');
  assertContains(textOf(detail), 'Rota review', 'old subject must stay inside its bubble');
  assertContains(textOf(detail), 'Please review the rota for next week.', 'incoming body missing');
  assertContains(textOf(detail), 'Thanks for the update.', 'outgoing body missing');
  assert(!document.getElementById('message-subject'), 'subject field must be removed');
  assert(!textOf(detail).includes('Reply'), 'duplicate Reply button must be removed');
  assert(!textOf(detail).includes('New message'), 'duplicate New message button must be removed');

  const bubbleRows = detail.querySelectorAll('.message-bubble-row');
  assertEqualLocal(bubbleRows.length, 2, 'bubble count mismatch');
  assert(bubbleRows[0].classList.contains('is-incoming'), 'older incoming bubble must render left/first');
  assert(bubbleRows[1].classList.contains('is-outgoing'), 'newer outgoing bubble must render right/last');
  assert(detail.querySelectorAll('.message-day').length >= 1, 'date separator missing');
  const download = detail.querySelector('.message-attachment__download');
  assert(download, 'attachment download action missing');
  assertContains(download.getAttribute('href'), '/messages/m1/attachment', 'attachment download URL missing');
  assert(!bubbleRows[0].innerHTML.includes('<img'), 'user content must never be rendered as HTML');

  // Contact details open from the i button, not a composer modal.
  await document.getElementById('message-contact-info').dispatch('click');
  await settle();
  const contactDialog = document.getElementById('app-dialog');
  assert(contactDialog && contactDialog.open, 'contact details dialog missing');
  assertContains(textOf(contactDialog), 'Contact details', 'contact details title missing');
  assertContains(textOf(contactDialog), 'Doc Sender', 'contact details name missing');
  assertContains(textOf(contactDialog), 'Doctor', 'contact details role missing');
  assertContains(textOf(contactDialog), 'Active', 'contact details status missing');
  assertContains(textOf(contactDialog), 'Available for messages', 'contact details messaging state missing');
  const closeButton = document.getElementById('app-dialog-actions').querySelector('button');
  assert(closeButton, 'contact details close action missing');
  await closeButton.dispatch('click');
  await settle();
  assert(!contactDialog.open, 'contact details dialog must close');

  // Composer: Enter sends, Shift+Enter and IME confirmation stay in the field.
  const composer = document.getElementById('message-composer');
  assert(composer, 'inline composer missing');
  const bodyInput = document.getElementById('message-body');
  bodyInput.value = 'Thanks for the update.';
  await bodyInput.dispatch('input');
  await bodyInput.dispatch('keydown', { key: 'Enter', shiftKey: true });
  await settle();
  await bodyInput.dispatch('keydown', { key: 'Enter', isComposing: true });
  await settle();
  assertEqualLocal(sentMessages.length, 0, 'Shift+Enter/IME must not send');
  await bodyInput.dispatch('keydown', { key: 'Enter' });
  await settle(30);
  assertEqualLocal(sentMessages.length, 1, 'Enter must send the message');
  assertEqualLocal(sentMessages[0].recipient_id, 'u9', 'conversation recipient missing');
  assertEqualLocal(sentMessages[0].subject, null, 'new messages must send an empty subject');
  assertEqualLocal(sentMessages[0].body, 'Thanks for the update.', 'message body missing');
  assertContains(textOf(document.getElementById('messages-detail')), 'Thanks for the update.', 'sent bubble missing');

  // Attachments stay multipart, bounded and subject-free.
  const fileInput = document.getElementById('message-file');
  assert(fileInput, 'attachment file input missing after re-render');
  const file = new File(['hello attachment'], 'notes.txt', { type: 'text/plain' });
  fileInput.files = [file];
  await fileInput.dispatch('change');
  assertContains(textOf(document.getElementById('message-attachment-preview')), 'notes.txt', 'selected attachment chip missing');
  document.getElementById('message-body').value = 'Attached notes.';
  await document.getElementById('message-body').dispatch('input');
  await document.getElementById('message-composer').dispatch('submit');
  await settle(30);
  assertEqualLocal(sentAttachments.length, 1, 'attachment send request missing');
  assertEqualLocal(sentAttachments[0].get('recipient_id'), 'u9', 'attachment recipient missing');
  assertEqualLocal(sentAttachments[0].get('subject'), null, 'attachment must not send a subject');
  assertEqualLocal(sentAttachments[0].get('file').name, 'notes.txt', 'attachment file missing');
  assertEqualLocal(sentAttachments[0].get('body'), 'Attached notes.', 'attachment body missing');

  // Bounded live conversation search updates from typed input, not a submit,
  // and never swaps the list for the custom loading animation.
  document.getElementById('messages-search').value = 'rota';
  await document.getElementById('messages-search').dispatch('input');
  await settle(300);
  assert(
    calls.some((call) => call.url.includes('/messages/conversations') && call.url.includes('q=rota')),
    'live conversation search request missing',
  );
  assert(
    calls.filter((call) => call.url.includes('/messages/conversations') && call.url.includes('q=rota')).length === 1,
    'live conversation search must debounce to one request',
  );
  assert(
    !document.getElementById('messages-region').querySelector('.loading-block, .heart-loader'),
    'conversation search must not show the custom loading animation',
  );
  assert(!textOf(document.getElementById('messages-workspace')).includes('message found'), 'legacy count text must stay removed');
  assert(!textOf(document.getElementById('messages-workspace')).includes('0 unread'), 'legacy unread text must stay removed');
});

await check('messages conversation paginates older bubbles and disables sending for inactive history', async () => {
  const calls = [];
  const pageCalls = [];
  const olderItems = [];
  for (let index = 0; index < 50; index += 1) {
    olderItems.push({
      ...MESSAGE_FROM_ME,
      id: `filler-${index}`,
      body: `Filler message ${index}`,
      created_at: `2026-12-24T09:${String(index % 60).padStart(2, '0')}:00Z`,
      updated_at: `2026-12-24T09:${String(index % 60).padStart(2, '0')}:00Z`,
    });
  }
  const oldest = {
    ...MESSAGE_FROM_DOC,
    id: 'm-oldest',
    body: 'Oldest history message.',
    read_at: '2026-12-20T09:00:00Z',
    subject: 'Older subject',
    attachment: null,
    created_at: '2026-12-20T09:00:00Z',
    updated_at: '2026-12-20T09:00:00Z',
  };
  const newestFirst = [...olderItems, oldest];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_INACTIVE],
      total: 2,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: newestFirst,
        total: 51,
        limit: 50,
        offset: 0,
      },
      u12: {
        items: [MESSAGE_CONVERSATION_INACTIVE.last_message],
        total: 1,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  const baseFetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_INACTIVE],
      total: 2,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: newestFirst,
        total: 51,
        limit: 50,
        offset: 0,
      },
      u12: {
        items: [MESSAGE_CONVERSATION_INACTIVE.last_message],
        total: 1,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/messages/conversations/u9')) pageCalls.push(String(url));
    return baseFetch(url, init);
  };
  await freshPage('messages.js');
  await settle(30);
  const region = document.getElementById('messages-region');
  await region.querySelectorAll('.conversation-row')[0].dispatch('click');
  await settle(30);
  const olderButton = document.getElementById('message-load-older');
  assert(olderButton, 'older-message pagination button missing');
  assert(pageCalls.some((url) => url.includes('offset=0')), 'newest page was not requested');
  await olderButton.dispatch('click');
  await settle(30);
  assert(pageCalls.some((url) => url.includes('offset=50')), 'older page request missing');
  const detailText = textOf(document.getElementById('messages-detail'));
  assertContains(detailText, 'Oldest history message.', 'older page content missing');
  assert(detailText.indexOf('Oldest history message.') < detailText.indexOf('Filler message 0'), 'older messages must prepend in chronological order');

  // Inactive colleague: history readable, composer disabled.
  await document.querySelector('.messages-workspace')?.classList.remove('is-reading');
  await document.getElementById('messages-region').querySelectorAll('.conversation-row')[1].dispatch('click');
  await settle(30);
  const inactiveDetail = document.getElementById('messages-detail');
  assertContains(textOf(inactiveDetail), 'Old subject', 'inactive history subject missing');
  assertContains(textOf(inactiveDetail), 'History stays readable.', 'inactive history body missing');
  assert(!document.getElementById('message-send'), 'inactive conversation must not expose a send button');
  assertContains(textOf(inactiveDetail), 'sending is disabled', 'inactive history notice missing');
});

await check('messages lists all colleague chats without messages and sends without a recipient picker', async () => {
  const calls = [];
  const sentMessages = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/messages',
      response: ({ body }) => {
        sentMessages.push(body);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-new-chat',
            sender_id: 'u2',
            sender_display_name: 'Cal Admin',
            recipient_id: body.recipient_id,
            recipient_display_name: 'Admin Person',
            subject: body.subject ?? null,
            body: body.body,
            attachment: null,
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    conversationMessages: { u11: { items: [], total: 0, limit: 50, offset: 0 } },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle(30);
  assert(!document.getElementById('messages-new'), 'New chat button must be removed');
  assert(!document.getElementById('message-recipient'), 'recipient picker must be removed');
  const region = document.getElementById('messages-region');
  let rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 3, 'all colleague chats must be openable even with no messages');
  for (const expected of ['Doc Sender', 'Nurse Person', 'Admin Person']) {
    assertContains(textOf(region), expected, `empty chat list missing ${expected}`);
  }
  assertContains(textOf(region), 'No messages yet', 'empty chat preview missing');
  assert(
    calls.some((call) => call.url.includes('/messages/recipients')),
    'chat list must load the recipient directory',
  );

  // Dynamic search narrows the list immediately from the directory with no loader.
  document.getElementById('messages-search').value = 'Admin';
  await document.getElementById('messages-search').dispatch('input');
  rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 1, 'live search must filter directory chats immediately');
  assertContains(textOf(rows[0]), 'Admin Person', 'filtered empty chat wrong');
  assert(
    !region.querySelector('.loading-block, .heart-loader'),
    'live search must not render the custom loading animation',
  );
  await settle(300);
  rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 1, 'server search must keep matching directory chat');
  assertContains(textOf(rows[0]), 'Admin Person', 'matching directory chat lost after server search');
  document.getElementById('messages-search').value = '';
  await document.getElementById('messages-search').dispatch('input');
  await settle(300);
  rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 3, 'clearing search must restore all chats');

  const adminRow = rows.find((row) => textOf(row).includes('Admin Person'));
  assert(adminRow, 'Admin Person chat row missing');
  await adminRow.dispatch('click');
  await settle(30);
  const detail = document.getElementById('messages-detail');
  assertContains(textOf(detail), 'Admin Person', 'empty chat header missing');
  assertContains(textOf(detail), 'No messages yet', 'empty chat state missing');
  assert(!document.getElementById('message-recipient'), 'opened empty chat must not show a recipient picker');
  document.getElementById('message-body').value = 'Hello Admin.';
  await document.getElementById('message-body').dispatch('input');
  await document.getElementById('message-composer').dispatch('submit');
  await settle(40);
  assertEqualLocal(sentMessages.length, 1, 'empty chat send request missing');
  assertEqualLocal(sentMessages[0].recipient_id, 'u11', 'empty chat recipient missing');
  assertEqualLocal(sentMessages[0].subject, null, 'message must not send a subject');
  assertEqualLocal(sentMessages[0].body, 'Hello Admin.', 'message body missing');
  assertContains(textOf(detail), 'Hello Admin.', 'sent bubble missing in empty chat');
  assert(
    calls.some((call) => call.url.includes('/messages/conversations/u11')),
    'opening an empty chat must load its empty history',
  );

  // Doctors share the same chat surface (all colleague chats) but no Staff Management nav.
  globalThis.fetch = makeFetch({
    me: MESSAGING_DOCTOR,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    conversationMessages: { u9: { items: [], total: 0, limit: 50, offset: 0 } },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const doctorDocument = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle(30);
  const doctorNav = textOf(doctorDocument.getElementById('site-nav'));
  assertContains(doctorNav, 'Messages', 'doctor nav item missing');
  assert(!doctorNav.includes('Staff Management'), 'doctor must not see Staff Management nav');
  const doctorText = textOf(doctorDocument.getElementById('messages-region'));
  for (const expected of ['Doc Sender', 'Nurse Person', 'Admin Person']) {
    assertContains(doctorText, expected, `doctor empty chat list missing ${expected}`);
  }

  // Nurses share the chats surface and can open any colleague chat, even empty.
  const nurseCalls = [];
  globalThis.fetch = makeFetch({
    me: NURSE,
    calls: nurseCalls,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    conversationMessages: {
      u9: { items: [], total: 0, limit: 50, offset: 0 },
      u10: { items: [], total: 0, limit: 50, offset: 0 },
      u11: { items: [], total: 0, limit: 50, offset: 0 },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const nurseDocument = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle(30);
  const nurseNav = textOf(nurseDocument.getElementById('site-nav'));
  assertContains(nurseNav, 'Messages', 'nurse nav item missing');
  assert(!nurseNav.includes('Staff Management'), 'nurse must not see Staff Management nav');
  const nurseText = textOf(nurseDocument.getElementById('messages-region'));
  for (const expected of ['Doc Sender', 'Nurse Person', 'Admin Person']) {
    assertContains(nurseText, expected, `nurse empty chat list missing ${expected}`);
  }
  assert(!nurseDocument.getElementById('messages-new'), 'nurse must not get the removed New chat button');
  const nurseRows = nurseDocument.getElementById('messages-region').querySelectorAll('.conversation-row');
  assertEqualLocal(nurseRows.length, 3, 'nurse must see all three colleague chats');
  await nurseRows.find((row) => textOf(row).includes('Doc Sender')).dispatch('click');
  await settle(30);
  assert(
    nurseCalls.some((call) => call.url.includes('/messages/conversations/u9')),
    'nurse must open an empty Doctor chat',
  );
  assertContains(textOf(nurseDocument.getElementById('messages-detail')), 'Doc Sender', 'nurse empty chat header missing');
});

await check('messages voice recording inserts an editable transcript without auto-sending', async () => {
  const calls = [];
  const sentMessages = [];
  const voiceCalls = [];
  const routes = [
    ...voiceJobRoutes({
      voiceCalls,
      jobId: 'job-message-1',
      status: () => ({
        job_id: 'job-message-1',
        status: 'completed',
        transcript: {
          text: 'Voice transcript ready.',
          language: 'en',
          model: 'large-v3-turbo-q8_0',
          duration_seconds: 2.2,
        },
        error: null,
      }),
    }),
    {
      method: 'POST',
      match: '/api/v1/messages',
      response: ({ body }) => {
        sentMessages.push(body);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-voice-send',
            subject: null,
            body: body.body,
            created_at: '2026-12-29T10:00:00Z',
            updated_at: '2026-12-29T10:00:00Z',
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes,
    messages: { items: [MESSAGE_CONVERSATION], total: 1, limit: 50, offset: 0 },
    conversationMessages: {
      u9: { items: [MESSAGE_FROM_DOC], total: 1, limit: 50, offset: 0 },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
    await freshPage('messages.js');
    await settle(30);
    await document.getElementById('messages-region').querySelector('.conversation-row').dispatch('click');
    await settle(30);

    const orb = document.getElementById('message-voice-orb');
    assert(orb, 'microphone button missing from the composer');
    assertEqualLocal(orb.disabled, false, 'appointment:write account must get a usable microphone');
    const body = document.getElementById('message-body');
    body.value = 'Existing draft.';
    await body.dispatch('input');

    await orb.dispatch('click');
    await settle(30);
    const surface = document.getElementById('message-voice-surface');
    assert(surface && surface.hidden === false, 'recording surface missing');
    assertContains(textOf(surface), 'Recording', 'recording label missing');
    const stop = buttonByText(surface, 'Stop recording');
    assert(stop, 'stop recording control missing');
    await stop.dispatch('click');
    await waitFor(() => body.value.includes('Voice transcript ready.'), 2000);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'transcription request missing');
    assertContains(body.value, 'Existing draft.', 'existing draft must be preserved');
    assertContains(body.value, 'Voice transcript ready.', 'transcript must be inserted into the composer');
    assertEqualLocal(sentMessages.length, 0, 'voice transcript must not auto-send');
    assertEqualLocal(surface.hidden, true, 'voice surface must hide after transcription');

    await document.getElementById('message-composer').dispatch('submit');
    await settle(40);
    assertEqualLocal(sentMessages.length, 1, 'confirming the transcript must send it as text');
    assertContains(sentMessages[0].body, 'Voice transcript ready.', 'confirmed transcript missing from sent message');
    assert(!sentMessages[0].body.includes('audio/'), 'messages must send text, not audio');
  } finally {
    media.restore();
  }
});

report();
