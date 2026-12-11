import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:tls';

// An isolated fixture. It only accepts example.test recipients and does not relay mail.
const mail = new Map();
const recipientPattern = /^<([\w.+-]+@example\.test)>$/i;

function confirmationCode(message) {
  const part = /(?:^|\r\n)Content-Type: text\/plain[^\r\n]*\r\n([\s\S]*?)\r\n\r\n([\s\S]*?)(?=\r\n--|$)/i.exec(message);
  const [headers, body] = part?.slice(1) ?? ['', message];
  const plain = /Content-Transfer-Encoding:\s*base64/i.test(headers) ? Buffer.from(body, 'base64').toString('utf8')
    : body.replace(/=\r\n/g, '').replace(/=([a-f\d]{2})/gi, (_, byte) => String.fromCharCode(parseInt(byte, 16)));
  return /(?:^|\r?\n)(\d{6}|\d{8})(?:\r?\n|$)/.exec(plain)?.[1];
}

createTlsServer({ key: readFileSync('/qa/smtp.key'), cert: readFileSync('/qa/smtp.crt') }, socket => {
  let buffer = '';
  let receiving = false;
  let recipients = [];
  const message = [];
  socket.setEncoding('utf8');
  socket.setTimeout(15000, () => socket.destroy());
  socket.on('error', () => {});
  socket.write('220 qa-smtp MeTeam release fixture\r\n');
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 2 * 1024 * 1024) { socket.destroy(); return; }
    let end;
    while ((end = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (receiving) {
        if (line === '.') {
          const code = confirmationCode(message.join('\r\n'));
          if (code) for (const recipient of recipients) mail.set(recipient, code);
          receiving = false;
          socket.write('250 received\r\n');
        } else if (message.length < 12000) message.push(line.replace(/^\.\./, '.'));
      } else if (/^(EHLO|HELO) /i.test(line)) socket.write('250 qa-smtp\r\n');
      else if (/^MAIL FROM:/i.test(line)) { recipients = []; message.length = 0; socket.write('250 sender ok\r\n'); }
      else if (/^RCPT TO:/i.test(line)) {
        const recipient = recipientPattern.exec(line.slice(8).trim())?.[1];
        if (recipient) { recipients.push(recipient.toLowerCase()); socket.write('250 recipient ok\r\n'); }
        else socket.write('550 fixture recipients only\r\n');
      } else if (line === 'DATA' && recipients.length) { receiving = true; socket.write('354 send message\r\n'); }
      else if (line === 'QUIT') socket.end('221 bye\r\n');
      else socket.write('502 command unavailable\r\n');
    }
  });
}).listen(2465, '0.0.0.0');

createServer((req, res) => {
  const url = new URL(req.url, 'http://qa-smtp');
  const code = req.method === 'GET' && url.pathname === '/code' && mail.get((url.searchParams.get('recipient') ?? '').toLowerCase());
  res.writeHead(code ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(code ? { code } : { ok: false }));
}).listen(8025, '0.0.0.0');
