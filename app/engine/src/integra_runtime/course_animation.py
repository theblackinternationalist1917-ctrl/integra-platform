"""Bounded scene data for capable models; the player never executes generated JavaScript."""
from . import course_schemas as s


def schema(base):
    def number(lo=-5000, hi=5000): return {'type': 'number', 'minimum': lo, 'maximum': hi}
    text = lambda maximum: {'type': 'string', 'maxLength': maximum}
    inks = {'type': 'string', 'enum': ['none', 'ink', 'muted', 'accent', 'gold', 'surface']}
    common = {'id': text(24), 'fill': inks, 'stroke': inks, 'strokeWidth': number(0, 6),
              'opacity': number(0, 1), 'originX': number(), 'originY': number()}
    shapes = {'rect': {'x': number(), 'y': number(), 'width': number(0), 'height': number(0), 'rx': number(0)},
              'circle': {'cx': number(), 'cy': number(), 'r': number(0)},
              'ellipse': {'cx': number(), 'cy': number(), 'rx': number(0), 'ry': number(0)},
              'line': {k: number() for k in ('x1', 'y1', 'x2', 'y2')},
              'path': {'d': text(3000)},
              'text': {'x': number(), 'y': number(), 'text': text(120), 'fontSize': number(12, 72),
                       'anchor': {'type': 'string', 'enum': ['start', 'middle', 'end']}}}
    elements = {'anyOf': [s.obj({**common, 'type': s.literal(kind), **fields}) for kind, fields in shapes.items()]}
    track = s.obj({'target': text(24), 'property': {'type': 'string', 'enum': ['translateX', 'translateY', 'rotation', 'scale', 'opacity',
        'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'fontSize']}, 'expression': text(300)})
    return s.obj({'kind': s.literal('animation'), **base, 'width': number(240, 1200), 'height': number(160, 800),
                  'duration': number(2, 30), 'loop': s.BOOL, 'elements': s.arr(elements, 1, 64), 'tracks': s.arr(track, 1, 48)})
