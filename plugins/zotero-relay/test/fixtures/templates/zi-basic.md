---
title: "{{title}}"
citekey: {{citekey}}
year: {{date | format("YYYY")}}
---

# {{title}}

**Authors:** {%- for creator in creators %} {{creator.firstName}}{{creator.name}} {{creator.lastName}}{% if not loop.last %},{% endif %}{% endfor %}
**Published in:** {{publicationTitle}}
[Open in Zotero]({{desktopURI}})

## Abstract
{{abstractNote}}

## Annotations
{% for annotation in annotations -%}
{%- if annotation.annotatedText -%}
> <mark style="background: {{annotation.color}}">{{annotation.annotatedText}}</mark> [(p. {{annotation.pageLabel}})]({{annotation.desktopURI}})
{% endif -%}
{%- if annotation.imageRelativePath -%}
![[{{annotation.imageRelativePath}}]]
{% endif -%}
{%- if annotation.comment %}
{{annotation.comment}}
{% endif %}
{% endfor -%}
