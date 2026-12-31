"""Create the dedicated Dreamer conversation and message tables."""

import sqlalchemy as sa
from alembic import op

from studio.db import UTCDateTime

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The schema-only CLI can also prepare a local database before its Alembic upgrade.
    op.create_table(
        "dreamer_conversations",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("device_id", sa.String(32), sa.ForeignKey("devices.id", ondelete="CASCADE"), nullable=False),
        sa.Column("title", sa.String(100), nullable=False),
        sa.Column("created_at", UTCDateTime(timezone=True), nullable=False),
        sa.Column("updated_at", UTCDateTime(timezone=True), nullable=False),
        if_not_exists=True,
    )
    op.create_index("ix_dreamer_conversations_owner_updated", "dreamer_conversations", ["device_id", "updated_at"],
                    if_not_exists=True)
    op.create_table(
        "dreamer_messages",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("conversation_id", sa.String(32),
                  sa.ForeignKey("dreamer_conversations.id", ondelete="CASCADE"), nullable=False),
        sa.Column("job_id", sa.String(32), sa.ForeignKey("jobs.id", ondelete="SET NULL")),
        sa.Column("image_id", sa.String(32), sa.ForeignKey("media.id", ondelete="SET NULL")),
        sa.Column("role", sa.String(10), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.CheckConstraint("role IN ('user', 'assistant')", name="ck_dreamer_messages_role"),
        sa.CheckConstraint("kind IN ('chat', 'generation')", name="ck_dreamer_messages_kind"),
        sa.UniqueConstraint("job_id", "role", name="uq_dreamer_messages_job_role"),
        if_not_exists=True,
    )
    op.create_index("ix_dreamer_messages_conversation_id", "dreamer_messages", ["conversation_id", "id"],
                    if_not_exists=True)


def downgrade() -> None:
    op.drop_table("dreamer_messages")
    op.drop_table("dreamer_conversations")
