{% set first = annotations | first | setAttribute("label", "Lead highlight") %}
{{ first.label }}: {{ first.annotatedText }}
{% set summary = {"count": annotations.length, "pages": annotations | map(attribute="page") | join("/")} %}
{{ summary.count }} annotations on pages {{ summary.pages }}
{% set extra = summary | setAttribute("note", "ok") %}{{ extra.note }}
