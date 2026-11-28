{# comment that should vanish #}
{%- set n = annotations | length -%}
Count {{ n }}, half {{ n / 2 }}, floor {{ n // 2 }}, mod {{ n % 2 }}, pow {{ 2 ** 3 }}, neg {{ -n | abs }}
Concat {{ "a" ~ 1 ~ none ~ "b" }}; plus {{ "x" + 1 }}; {{ 1 + 2 * 3 - 4 / 2 }}
Compare {{ n > 3 }} {{ n == "5" }} {{ n === 5 }} {{ n != 4 }} {{ 1 < 2 < 3 }}
Logic {{ true and "yes" }} {{ false or "fallback" }} {{ not none }} {{ "Yellow" in annotations | map(attribute="colorCategory") }} {{ "z" not in "abc" }}
Inline {{ "many" if n > 2 else "few" }} [{{ "shown" if false }}]
Tests {{ missing is defined }} {{ title is string }} {{ n is odd }} {{ 9 is divisibleby(3) }} {{ none is none }} {{ title is not number }}
Access {{ creators[0]["lastName"] }} {{ annotations[1].attachment.itemKey }} {{ missing.deep.prop }} {{ title[0] }} {{ tags[1].tag }}
Methods {{ title.toUpperCase() }} {{ title.split(" ").length }} {{ citekey.startsWith("he") }} {{ collections.join(" & ") }} {{ collections.indexOf("Vision") }} {{ title.replace("Deep", "Shallow") }} {{ importDate.format("YYYY") }} {{ 3.14159.toFixed(2) }}
Filters {{ title | lower }} | {{ title | wordcount }} | {{ "  pad  " | trim }} | {{ "hello world" | capitalize }} | {{ "a<b>&" | escape }} | {{ "<p>x</p> <i>y</i>" | striptags }} | {{ "l1\nl2" | nl2br }}
Numbers {{ "42" | int + 1 }} {{ "x" | int(7) }} {{ "3.5" | float }} {{ 2.567 | round(2) }} {{ 2.5 | round(0, "floor") }} {{ -3 | abs }}
Lists {{ [3, 1, 2] | sort | join(",") }} {{ [3, 1, 2] | sort(true) | join(",") }} {{ ["b", "A", "c"] | sort | join("") }} {{ [1,2,3,4,5] | batch(2) | dump }} {{ [1,2,3,4,5] | slice(2) | dump }} {{ [1,2,3] | reverse | join("") }} {{ "abc" | reverse }} {{ [1,2,3] | first }}{{ [1,2,3] | last }} {{ "abc" | list | join("-") }}
Dicts {{ {"b": 1, "a": 2} | dump }} {{ {"b": 1} | length }} {% for k, v in {"x": 1, "y": 2} %}{{k}}={{v}};{% endfor %} {{ {"q": "a b", "n": 1} | urlencode }} {{ "a b&c" | urlencode }}
Strings {{ "The quick brown fox" | truncate(9) }} {{ "The quick brown fox" | truncate(9, true) }} {{ "ab" | replace("", "-") }} {{ "aaa" | replace("a", "b", 2) }} {{ "x-y-z" | replace(r/-/g, "+") }} {{ "hello" | title }} {{ undefinedVar | default("dflt") }} {{ "" | default("empty", true) }} {{ none | d("n") }}
Dump {{ annotations[0].date | dump }} {{ [1, "two", none, true] | dump(2) }}
Range {% for i in range(3) %}{{ i }}{% endfor %} {% for i in range(1, 10, 3) %}{{ i }}{% endfor %}
{% for a in annotations %}{{ loop.index }}/{{ loop.index0 }}/{{ loop.revindex }}/{{ loop.revindex0 }}/{{ loop.first }}/{{ loop.last }}/{{ loop.length }} {% endfor %}
{% for x in [] %}never{% else %}empty loop{% endfor %} {% for x in missing %}never{% else %}missing loop{% endfor %}
{% for c in "abc" %}{{ c }}.{% endfor %} {% for a, b in [[1, 2], [3, 4]] %}{{ a + b }}{% endfor %}
{% set counter = 0 %}{% for a in annotations %}{% set counter = counter + 1 %}{% set inner = 1 %}{% endfor %}counter={{ counter }} inner={{ inner }}
{% if n > 10 %}big{% elif n > 3 %}medium{% elseif n > 1 %}small{% else %}tiny{% endif %}
{% raw %}{{ not rendered }} {% if %}{% endraw %}
   {%- if true %}   trimmed-left{% endif -%}   
   {{- " tight " -}}   
end
{% set a, b = "same" %}{{ a }}={{ b }}
{# multi
line comment #}line after comment
{{ annotations | groupby("type") | dump }}
{{ annotations | sort(false, false, "pageLabel") | map(attribute="pageLabel") | join(" ") }}
{{ creators | selectattr("lastName") | map(attribute="lastName") | join(", ") }}
{{ tags | map(attribute="missing", default="?") | join("") }}
