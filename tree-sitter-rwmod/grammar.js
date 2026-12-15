const caseInsensitive = (text) =>
  new RegExp(
    [...text]
      .map((character) => {
        const lower = character.toLowerCase();
        const upper = character.toUpperCase();
        return lower === upper ? character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : `[${lower}${upper}]`;
      })
      .join(""),
  );

const classifiedKey = (...names) => {
  const patterns = names.map(caseInsensitive);
  return token(prec(3, patterns.length === 1 ? patterns[0] : choice(...patterns)));
};

const propertyLine = ($, key, value) =>
  prec.right(
    seq(
      field("key", key),
      field("separator", $.separator),
      optional(field("value", value)),
      optional($._line_ending),
    ),
  );

module.exports = grammar({
  name: "rwmod",

  extras: ($) => [/[ \t\f]/],

  rules: {
    source_file: ($) => seq(optional($.bom), repeat(choice($.comment, $.section, $.property, $.blank_line))),

    bom: () => /\uFEFF/,

    blank_line: ($) => $._line_ending,

    comment: ($) =>
      prec.right(
        seq(
          field("marker", $.comment_marker),
          optional(field("text", $.comment_text)),
          optional($._line_ending),
        ),
      ),

    comment_marker: () => choice("#", ";", "//"),
    comment_text: () => token(prec(2, /[^\r\n]+/)),

    section: ($) =>
      prec.right(
        seq(
          "[",
          field("name", $.section_name),
          "]",
          optional(field("comment", $.inline_comment)),
          optional($._line_ending),
        ),
      ),

    section_name: () => token.immediate(/[^\]\r\n]+/),
    inline_comment: ($) => seq($.comment_marker, optional($.comment_text)),

    property: ($) =>
      choice(
        propertyLine($, $.inheritance_key, $.inheritance_value),
        propertyLine($, $.reference_key, $.reference_value),
        propertyLine($, $.memory_key, $.memory_value),
        propertyLine($, $.message_key, $.message_value),
        propertyLine($, $.tag_key, $.tag_value),
        propertyLine($, $.asset_key, $.asset_value),
        propertyLine($, $.directive_key, $.value),
        propertyLine($, $.property_key, $.value),
      ),

    inheritance_key: () => classifiedKey("copyFrom"),

    reference_key: () =>
      token(
        prec(
          3,
          choice(
            ...[
              "convertTo",
              "spawnUnit",
              "spawnUnits",
              "produceUnit",
              "produceUnits",
              "projectile",
              "attachedTo",
              "slaveTo",
              "linkDelayWithTurret",
            ].map(caseInsensitive),
            /[bB][uU][iI][lL][tT][fF][rR][oO][mM]_[0-9]+_[nN][aA][mM][eE]/,
            /[@A-Za-z_][@A-Za-z0-9_.-]*_[pP][rR][oO][jJ][eE][cC][tT][iI][lL][eE]/,
          ),
        ),
      ),

    memory_key: () =>
      choice(
        classifiedKey("defineUnitMemory", "setUnitMemory"),
        token(prec(4, /@[mM][eE][mM][oO][rR][yY][ \t]+[^:=\r\n]+/)),
      ),

    message_key: () =>
      classifiedKey(
        "showMessageToPlayer",
        "showMessageToAllPlayers",
        "showQuickWarLogToPlayer",
        "debugMessage",
        "sendMessageWithData",
      ),

    tag_key: () =>
      classifiedKey(
        "tags",
        "temporarilyAddTags",
        "temporarilyRemoveTags",
        "globallyAddTags",
        "globallyRemoveTags",
        "resetToDefaultTags",
      ),

    asset_key: () =>
      classifiedKey(
        "image",
        "image_wreak",
        "image_turret",
        "image_shadow",
        "image_back",
        "imageScale",
        "soundOnAttackOrder",
        "soundOnMoveOrder",
        "soundOnNewSelection",
      ),

    directive_key: () =>
      token(prec(4, /@(?:[dD][eE][fF][iI][nN][eE]|[gG][lL][oO][bB][aA][lL])[ \t]+[^:=\r\n]+/)),

    property_key: () => token(prec(1, /[@A-Za-z_][@A-Za-z0-9_.-]*/)),

    separator: ($) => choice($.colon_separator, $.equals_separator),
    colon_separator: () => ":",
    equals_separator: () => "=",

    value: ($) => choice($.multiline_value, $.logic_boolean, $.raw_value),
    logic_boolean: () => token(prec(3, /[iI][fF][ \t]+[^\r\n]+/)),
    raw_value: () => token(prec(2, /[^\r\n]+/)),
    multiline_value: () =>
      token(prec(4, seq('"""', repeat(choice(/[^\"]+/, /\"[^\"]/, /\"\"[^\"]/)), '"""'))),
    inheritance_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),
    reference_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),
    memory_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),
    message_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),
    tag_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),
    asset_value: ($) => choice($.multiline_value, token(prec(2, /[^\r\n]+/))),

    _line_ending: () => /\r\n|\n|\r/,
  },
});
