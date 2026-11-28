## Highlights by colour
{% for color, items in annotations | groupby("colorCategory") %}
### {{ color }} ({{ items | length }})
{% for a in items | sort(attribute="page") -%}
- {{ a.annotatedText if a.annotatedText else "(" ~ a.type ~ ")" }} — p. {{ a.pageLabel }}
{% endfor %}
{%- endfor %}
{% set yellow = annotations | filterby("colorCategory", "startswith", "Yel") %}
Yellow count: {{ yellow.length }}
{% if annotations | selectattr("comment") | length > 1 %}Several annotations have comments.{% endif %}
Without comments: {{ annotations | rejectattr("comment") | map(attribute="key") | join(", ") }}
