"""films, and text results for jobs

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-30 19:30:00
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

import studio.db

revision = '0002'
down_revision = '0001'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('jobs', schema=None) as batch_op:
        batch_op.add_column(sa.Column('output_text', sa.Text(), nullable=True))

    op.create_table('films',
    sa.Column('id', sa.String(length=32), nullable=False),
    sa.Column('device_id', sa.String(length=32), nullable=True),
    sa.Column('title', sa.String(length=200), nullable=False),
    sa.Column('idea', sa.Text(), nullable=False),
    sa.Column('status', sa.String(length=20), nullable=False),
    sa.Column('settings', sa.JSON(), nullable=False),
    sa.Column('cast', sa.JSON(), nullable=False),
    sa.Column('scenes', sa.JSON(), nullable=False),
    sa.Column('storyboard_job_id', sa.String(length=32), nullable=True),
    sa.Column('final_media_id', sa.String(length=32), nullable=True),
    sa.Column('error', sa.Text(), nullable=True),
    sa.Column('created_at', studio.db.UTCDateTime(timezone=True), nullable=False),
    sa.Column('updated_at', studio.db.UTCDateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['device_id'], ['devices.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('films', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_films_status'), ['status'], unique=False)
        batch_op.create_index(batch_op.f('ix_films_created_at'), ['created_at'], unique=False)


def downgrade() -> None:
    with op.batch_alter_table('films', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_films_created_at'))
        batch_op.drop_index(batch_op.f('ix_films_status'))
    op.drop_table('films')
    with op.batch_alter_table('jobs', schema=None) as batch_op:
        batch_op.drop_column('output_text')
