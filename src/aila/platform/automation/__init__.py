"""Platform automation -- schedule management and action registry."""

from croniter import croniter

from .context import AutomationContext
from .registry import AutomationAction, AutomationScheduleValidationError

__all__ = [
    "AutomationAction",
    "AutomationContext",
    "AutomationScheduleValidationError",
    "is_valid_cron_expression",
]


def is_valid_cron_expression(expression: str) -> bool:
    """Validate syntax and reject steps outside their cron field's range."""
    if not croniter.is_valid(expression):
        return False
    for field, (minimum, maximum) in zip(expression.split(), croniter.RANGES, strict=False):
        for component in field.split(","):
            _, separator, step = component.partition("/")
            if separator and (
                not step.isdecimal()
                or not 1 <= int(step) <= maximum - minimum + 1
            ):
                return False
    return True
