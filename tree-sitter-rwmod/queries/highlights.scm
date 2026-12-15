(comment) @comment

(section
  "[" @punctuation.bracket
  name: (section_name) @type
  "]" @punctuation.bracket)

(property
  key: (inheritance_key) @keyword.import)

(property
  key: (reference_key) @property)

(property
  key: (memory_key) @variable.special)

(property
  key: (message_key) @function.special)

(property
  key: (tag_key) @attribute)

(property
  key: (asset_key) @string.special.path)

(property
  key: (property_key) @property)

[(colon_separator) (equals_separator)] @operator
(logic_boolean) @string.special
[(inheritance_value) (reference_value) (memory_value) (message_value) (tag_value) (asset_value) (raw_value)] @string
