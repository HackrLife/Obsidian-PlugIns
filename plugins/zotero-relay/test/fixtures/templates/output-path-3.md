{{ itemType | capitalize }}/{{ date | format("YYYY") }}/{{ citekey | upper }} {{ title | replace(r/[^A-Za-z ]/g, "") | title }}.md
