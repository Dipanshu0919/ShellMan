"""Build recipient delivery timelines from a bounded Postfix log excerpt."""
import re

LOG_LINE = re.compile(
    r'^(?P<prefix>.*?)\bpostfix(?:[-\w]*)/(?:[\w.-]+/)*(?P<process>[\w.-]+)'
    r'\[\d+\]: (?P<queue>[A-Za-z0-9]{5,40}): (?P<message>.*)$'
)
TIME = re.compile(r'^(?:[A-Z][a-z]{2}\s+\d+\s+\d\d:\d\d:\d\d|\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d[^ ]*)')
RESULT = re.compile(r'(?:^|,\s+)status=(sent|deferred|bounced|expired)\b\s*(.*)$')
STATES = {'sent': 'delivered', 'deferred': 'deferred', 'bounced': 'bounced', 'expired': 'bounced'}
DELIVERY_PROCESSES = {'smtp', 'lmtp', 'local', 'virtual', 'pipe', 'error', 'discard'}
FIELDS = re.compile(r'(?:^|[\s,])(from|orig_to|to)=<([^>]*)>')
MAX_RESULTS = 30
MAX_EVENTS = 24


def search_delivery(log, query):
    """Return one result per matching recipient and queue lifetime."""
    by_recipient = '@' in query
    if re.fullmatch(r'[a-fA-F0-9]{5,15}', query):
        query = query.upper()
    address = query.casefold()
    queues = {}
    results = []

    def collect(queue_id, entry):
        if not by_recipient and queue_id != query:
            return
        accepted = entry['accepted']
        for recipient, lane in entry['recipients'].items() or (() if by_recipient else (('', {'events': [], 'aliases': set()}),)):
            if by_recipient and address not in {recipient.casefold(), *lane['aliases']}:
                continue
            events = ([accepted] if accepted else []) + lane['events']
            if not events:
                continue
            latest = events[-1]
            timeline = events if len(events) <= MAX_EVENTS else events[:1] + events[-(MAX_EVENTS - 1):]
            results.append((latest['index'], {
                'queue_id': queue_id, 'recipient': recipient, 'sender': entry['sender'],
                'latest': latest, 'events': timeline, 'event_count': len(events),
            }))

    for index, line in enumerate(log.splitlines()):
        match = LOG_LINE.match(line)
        if not match:
            continue
        queue_id, process, message = match['queue'], match['process'], match['message']
        result = RESULT.search(message) if process in DELIVERY_PROCESSES else None
        fields = dict(FIELDS.findall(message[:result.start()] if result else message))
        time_match = TIME.match(match['prefix'])
        timestamp = time_match[0] if time_match else ''
        event = {'index': index, 'time': timestamp, 'log': line[:2000]}
        if queue_id == 'NOQUEUE':
            if by_recipient and message.startswith('reject:') and fields.get('to', '').casefold() == address:
                collect('', {'accepted': None, 'sender': fields.get('from', ''), 'recipients': {
                    fields['to']: {'aliases': set(), 'events': [
                        dict(event, state='rejected', reason=message.split(';', 1)[-1][:800])
                    ]}
                }})
            continue
        entry = queues.setdefault(queue_id, {'accepted': None, 'sender': '', 'recipients': {}})
        if process == 'qmgr' and message == 'removed':
            collect(queue_id, queues.pop(queue_id))
            continue
        if process == 'qmgr' and 'from' in fields and entry['accepted'] is None:
            entry['sender'] = fields['from']
            entry['accepted'] = dict(event, state='accepted', reason='Postfix queued the message.')
        if 'to' not in fields or not result:
            continue
        lane = entry['recipients'].setdefault(fields['to'], {'events': [], 'aliases': set()})
        if fields.get('orig_to'):
            lane['aliases'].add(fields['orig_to'].casefold())
        reason = result[2].strip()
        if reason.startswith('(') and reason.endswith(')'):
            reason = reason[1:-1]
        state = 'discarded' if process == 'discard' and result[1] == 'sent' else STATES[result[1]]
        lane['events'].append(dict(event, state=state, reason=reason[:800]))

    for queue_id, entry in queues.items():
        collect(queue_id, entry)
    results.sort(key=lambda row: row[0], reverse=True)
    return {'items': [item for _, item in results[:MAX_RESULTS]], 'matches': len(results)}
