{%- set label = "p. " ~ annotation.pageLabel -%}
- [{{ annotation.colorCategory }}] {{ annotation.annotatedText | default("(no text)", true) }} ({{ label }}){% if annotation.comment %}: {{ annotation.comment }}{% endif %}
