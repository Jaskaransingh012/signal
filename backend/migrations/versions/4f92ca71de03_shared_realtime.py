"""Add the shared realtime event stream and call state."""

from alembic import op

from app.models import RealtimeCall, RealtimeClient, RealtimeEvent

revision = "4f92ca71de03"
down_revision = "c802f44a691c"
branch_labels = None
depends_on = None


def upgrade():
    for model in (RealtimeClient, RealtimeEvent, RealtimeCall):
        model.__table__.create(op.get_bind(), checkfirst=True)


def downgrade():
    for model in (RealtimeCall, RealtimeEvent, RealtimeClient):
        model.__table__.drop(op.get_bind(), checkfirst=True)
