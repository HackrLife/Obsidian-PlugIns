{% if isFirstImport %}First import.{% else %}Updated since {{ lastExportDate | format("YYYY-MM-DD") }}.{% endif %}
{% set changed %}{% for a in annotations | filterby("date", "dateonorafter", lastExportDate) %}{{ a.key }} {% endfor %}{% endset %}
Changed: {{ changed | trim }}
Before: {{ annotations | filterby("date", "datebefore", lastExportDate) | length }}
On or before: {{ annotations | filterby("date", "dateonorbefore", "2026-02-10T12:30:00Z") | length }}
Imported {{ importDate.format("dddd D MMMM YYYY") }}, {{ importDate.diff(lastImportDate, "days") }} days later.
