---
tags: {{ tags | map(attribute="tag") | map("replace", " ", "-") | list | dump }}
collections: {{ collections | dump }}
---
{{hashTags}}

{% for t in tags %}{{ "#" ~ t.tag | replace(" ", "_") }}{% if not loop.last %} {% endif %}{% endfor %}

## Notes
{{markdownNotes}}

{% for n in notes %}{{ n.note | striptags }}{% endfor %}

## Annotation tags
{% for a in annotations %}{% if a.tags.length %}- {{a.key}}: {{a.hashTags}}
{% endif %}{% endfor %}
