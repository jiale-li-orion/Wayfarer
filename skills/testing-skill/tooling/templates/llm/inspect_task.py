"""Minimal Inspect AI task skeleton. Replace the solver and scorer with the real agent/tool contract."""
from inspect_ai import Task, task
from inspect_ai.dataset import Sample
from inspect_ai.scorer import match
from inspect_ai.solver import generate

@task
def agent_smoke():
    return Task(
        dataset=[
            Sample(
                input="Return exactly the word READY.",
                target="READY",
                metadata={"failure_family": "basic_output_contract"},
            ),
        ],
        solver=generate(),
        scorer=match(location="exact"),
    )
