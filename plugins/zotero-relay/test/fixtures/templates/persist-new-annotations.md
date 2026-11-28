# {{title}}

{% persist "notes" %}{% if isFirstImport %}
## My notes

{% endif %}{% endpersist %}

## Annotations
{% persist "annotations" %}
{% set newAnnotations = annotations | filterby("date", "dateafter", lastImportDate) %}
{% if newAnnotations.length > 0 %}
### Imported on {{importDate | format("YYYY-MM-DD h:mm a")}}
{% for a in newAnnotations %}
- {{a.annotatedText or a.comment}} (p. {{a.pageLabel}})
{% endfor %}
{% endif %}
{% endpersist %}

%% Import Date: {{importDate | format()}} %%
