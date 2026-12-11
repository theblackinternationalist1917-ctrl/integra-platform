"""A fast structured decision layer that sits underneath an agent loop.

The reasoning LLM keeps planning, coding, synthesis and generation. Jev answers bounded
atomic judgments. Ordinary code owns control flow and turns judgments into actions.

The unit is an *event*, not a decision: every policy bound to an event is answered by one
request, because one state judged many ways is what Jev is fast and cheap at.
"""

from . import backends
from .backends import AnswerShapeError, BackendError, OpenAICompatTransport, answers_schema
from .batch import BadResponse, BatchResult, ask, transport_labels
from .hooks import (
    POLICY_FACTORIES,
    before_write,
    before_write_policy,
    default_plane,
    plane_with,
    post_tool,
    pre_turn,
    project_before_write,
    project_tool_result,
    project_turn_start,
    project_vault_turn,
    tool_result_policy,
    turn_start_policy,
    vault_turn,
    vault_turn_policy,
)
from .plane import (
    BEFORE_WRITE,
    TOOL_RESULT,
    TURN_START,
    VAULT_TURN,
    DecisionPlane,
    Evaluation,
    Policy,
)
from .policy import (
    THRESHOLDS,
    BeforeWriteDecision,
    PostToolDecision,
    PreTurnDecision,
    VaultTurnDecision,
)
from .questions import AnswerView, Battery, Gate, QuestionSpec
from .state import BudgetExceeded, DecisionState
from .trace import Trace, TraceWriter, read_jsonl, state_hash, to_jsonl
from .transport import (
    KIND_ERROR,
    KIND_OK,
    KIND_REFUSED,
    FakeTransport,
    LiveTransport,
    RecordedError,
    RecordedRefusal,
    RecordingTransport,
    ReplayTransport,
    entry_kind,
    from_env,
    read_fixture,
)

__all__ = [
    # plane
    "DecisionPlane", "Policy", "Evaluation", "TURN_START", "TOOL_RESULT", "VAULT_TURN",
    "BEFORE_WRITE", "default_plane", "plane_with", "POLICY_FACTORIES",
    # policies and projections shipped by the MVP
    "turn_start_policy", "tool_result_policy", "project_turn_start", "project_tool_result",
    "pre_turn", "post_tool",
    # the vault host's policies and projections
    "vault_turn_policy", "before_write_policy", "project_vault_turn", "project_before_write",
    "vault_turn", "before_write",
    # judgments
    "QuestionSpec", "Battery", "Gate", "AnswerView", "ask", "BatchResult",
    "THRESHOLDS", "PreTurnDecision", "PostToolDecision", "VaultTurnDecision",
    "BeforeWriteDecision", "BadResponse",
    # state and transports
    "DecisionState", "BudgetExceeded",
    "LiveTransport", "ReplayTransport", "RecordingTransport", "FakeTransport", "from_env",
    "read_fixture", "entry_kind", "KIND_OK", "KIND_ERROR", "KIND_REFUSED",
    "RecordedError", "RecordedRefusal", "transport_labels",
    # backends other than the one the thresholds were fitted on
    "backends", "OpenAICompatTransport", "BackendError", "AnswerShapeError", "answers_schema",
    # traces: the append-only record of what the plane did
    "Trace", "TraceWriter", "to_jsonl", "read_jsonl", "state_hash",
]
