"""Research workspace projection over canonical task children and request receipts."""
from . import task_context
from .metering import price
import hashlib


def attach(journal, record):
    return task_context.research(journal, record)


class LinkedResearch:
    def __init__(self, journal, record):
        self.journal = journal
        self.root = attach(journal, record)
        self.current = None
        self.receivers = {}

    def start(self, order, instruction_revision, budget):
        digest = task_context.binding(order) + ':' + str(instruction_revision)
        ident = self.root.prefix + ':' + order['id'] + ':v' + str(order['version']) + ':' + hashlib.sha256(digest.encode()).hexdigest()[:12]
        self.current = task_context.TaskContext(self.root.call, self.root.task_id, prefix=self.root.prefix)
        child = self.current.begin(ident, order['question'], digest,
            capabilities=['vault.read', 'search_web', 'fetch_url', 'private_draft'], budget=budget)
        def bind(record):
            next(o for o in record['orders'] if o['id'] == order['id'])['task_child_id'] = ident
            return record
        self.journal.change(bind)
        return child.get('result') if child['state'] == 'completed' else None

    def request(self, token):
        config = self.journal.session.config
        self.current.reserve(token, priced=bool(price(config, config.research_model or config.model)))
        self.receivers[token] = self.current

    def receipt(self, token, row):
        receiver = self.receivers.get(token)
        if receiver: receiver.receipt(token, row)

    def check(self):
        (self.current or self.root).check()

    def result(self, result, error):
        if self.current:
            if error: self.current.finish('incomplete')
            else: self.current.finish('completed', result)

    def sync(self, record):
        projected = self.root.projection()
        def update(latest):
            latest['usage'].update(projected)
            return latest
        return self.journal.change(update)

    def state(self, record):
        states = {'queued': 'interrupted', 'paused': 'interrupted', 'needs_input': 'incomplete'}
        state = states.get(record['state'], record['state'])
        if self.current and state not in ('running', 'completed'):
            try: self.current.finish(state)
            except task_context.Refused as exc:
                if exc.reason != 'cancelled': raise
        self.root.root_state(states.get(record['state'], record['state']), record['budget'],
            [o['task_child_id'] for o in record['orders'] if o.get('task_child_id')])
