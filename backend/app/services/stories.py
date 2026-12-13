import json
from datetime import timedelta

from sqlalchemy import select

from app.models import Contact, Story, now


def contacts_for(db, author_id):
    return set(
        db.scalars(select(Contact.contact_user_id).where(Contact.owner_id == author_id))
    )


def audience(db, story):
    connections = contacts_for(db, story.author_id)
    targets = set(json.loads(story.target_user_ids_json))
    if story.privacy_mode == "only":
        return connections & targets
    if story.privacy_mode == "except":
        return connections - targets
    return connections


def can_view_story(db, viewer_id, story):
    return viewer_id == story.author_id or viewer_id in audience(db, story)


def live_story():
    instant = now()
    return (Story.expires_at > instant) & (Story.created_at > instant - timedelta(hours=24))


def story_by_id(db, story_id):
    return db.scalar(
        select(Story).where(Story.id == story_id, live_story())
    )
