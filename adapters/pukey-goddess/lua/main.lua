-- Coplay OG · PUKEY GODDESS SHOT TRICK (Steam 1.0.2) read-only probe.
--
-- This mod only reads what the game is already showing on the player's
-- screen: the current dialogue text, visible choice labels, and a small
-- player-visible state snapshot. It never calls game actions, never sets a
-- property and never reads unrevealed cups/cards or future script assets.
-- It appends local JSONL records; the companion app tails that file.
--
-- Class/field names are interoperability facts found in PukeyModKit's SDK
-- dump and Unnori/cortico-world-dgr's public notes. No third-party code is
-- copied into this file. See CREDITS.md.

local SOURCE = "pukey-goddess"
local POLL_MS = 250

local function script_directory()
    local ok, info = pcall(debug.getinfo, 1, "S")
    local source = ok and info and info.source or ""
    source = source:gsub("^@", "")
    local base = source:match("^(.*)[/\\][Ss]cripts[/\\]main%.lua$")
    return base and (base .. "/") or "ue4ss/Mods/CoplayOGProbe/"
end

local BASE = script_directory()
local EVENTS_PATH = BASE .. "events.jsonl"
local DEBUG_PATH = BASE .. "probe.log"
local SESSION = tostring(os.time()) .. "-" .. tostring(math.floor(os.clock() * 1000) % 1000)
local seq = 0
local lastErrorAt = -100

local function trim(value)
    value = tostring(value or "")
    value = value:gsub("\r\n", "\n"):gsub("\r", "\n")
    return (value:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function log_line(message)
    local ok, file = pcall(io.open, DEBUG_PATH, "a")
    if ok and file then
        pcall(function()
            file:write(os.date("%Y-%m-%d %H:%M:%S ") .. tostring(message) .. "\n")
        end)
        pcall(file.close, file)
    end
end

local function log_error(where, why)
    local now = os.clock()
    if now - lastErrorAt < 10 then return end
    lastErrorAt = now
    log_line("ERROR " .. tostring(where) .. ": " .. tostring(why))
end

local JSON_ESCAPES = {
    ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f',
    ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
}

local function json_escape(value)
    return '"' .. tostring(value):gsub('[%c\\"]', function(ch)
        return JSON_ESCAPES[ch] or string.format("\\u%04x", string.byte(ch))
    end) .. '"'
end

local function json_encode(value)
    local value_type = type(value)
    if value_type == "nil" then return "null" end
    if value_type == "boolean" then return value and "true" or "false" end
    if value_type == "number" then
        if value ~= value or value == math.huge or value == -math.huge then return "null" end
        return tostring(value)
    end
    if value_type == "string" then return json_escape(value) end
    if value_type ~= "table" then return "null" end
    local count = 0
    local is_array = true
    for key in pairs(value) do
        count = count + 1
        if type(key) ~= "number" or key < 1 or key % 1 ~= 0 then is_array = false end
    end
    if count == 0 then return "{}" end
    local parts = {}
    if is_array and #value == count then
        for i = 1, count do parts[i] = json_encode(value[i]) end
        return "[" .. table.concat(parts, ",") .. "]"
    end
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = tostring(key) end
    table.sort(keys)
    for _, key in ipairs(keys) do
        parts[#parts + 1] = json_escape(key) .. ":" .. json_encode(value[key])
    end
    return "{" .. table.concat(parts, ",") .. "}"
end

-- Text already delivered in any story event (dialogue, choice, help, or a
-- previous screen-text event). Used only to avoid repeating the exact same
-- words when the same line is also seen as a visible TextBlock.
local emitted_text_keys = {}

local function text_event_key(value)
    return tostring(value):gsub("%s+", "")
end

local function append_event(event)
    seq = seq + 1
    if not event.id then event.id = SOURCE .. ":" .. SESSION .. ":" .. tostring(seq) end
    if type(event.text) == "string" then
        local key = text_event_key(event.text)
        if key ~= "" then emitted_text_keys[key] = true end
    end
    local line = '{"v":1,"source":"pukey-goddess","events":[' .. json_encode(event) .. ']}\n'
    local ok, file = pcall(io.open, EVENTS_PATH, "a")
    if not ok or not file then
        log_error("open events", file)
        return false
    end
    local wrote, err = pcall(function() file:write(line); file:flush() end)
    pcall(file.close, file)
    if not wrote then log_error("write events", err); return false end
    return true
end

local function valid(obj)
    if obj == nil then return false end
    local ok, result = pcall(function() return obj:IsValid() end)
    return ok and result == true
end

local function read(obj, key)
    local ok, value = pcall(function() return obj[key] end)
    if ok then return value end
    return nil
end

local function bool_of(value)
    return value == true or value == 1
end

local function num_of(value)
    if type(value) == "number" and value == value then return value end
    return nil
end

local function text_of(value)
    if value == nil then return "" end
    local ok, text = pcall(function() return value:ToString() end)
    if ok and text then return trim(text) end
    if type(value) == "string" then return trim(value) end
    return ""
end

-- ---------------------------------------------------------------------------
-- 1. Visible dialogue (UBCS_DialogueSubsystem). We only emit after visibility
--    is true; nothing is read ahead from story assets or script tables.
-- ---------------------------------------------------------------------------

local last_dialogue_key = nil
local dialogue_seen = false

local function dialogue_visible(dialogue)
    local ok, result = pcall(function() return dialogue:IsDialogueVisible() end)
    if ok and type(result) == "boolean" then return result end
    return bool_of(read(dialogue, "bDialogueVisible"))
end

local function poll_dialogue()
    local ok, dialogue = pcall(FindFirstOf, "BCS_DialogueSubsystem")
    if not ok or not valid(dialogue) then return end
    if not dialogue_seen then dialogue_seen = true; log_line("dialogue subsystem found") end
    if not dialogue_visible(dialogue) then return end

    local text = text_of(read(dialogue, "CurrentDialogueText"))
    if text == "" then return end

    local request_id = 0
    local direct_id = num_of(read(dialogue, "DialogueRequestId"))
    if direct_id then request_id = direct_id end
    local ok_req, request = pcall(function() return dialogue.CurrentDialogueRequest end)
    if ok_req and request then
        local request_id_value = num_of(read(request, "RequestID"))
        if request_id_value then request_id = request_id_value end
    end

    local speaker = ""
    local style = nil
    if ok_req and request then
        speaker = text_of(read(request, "Speaker"))
        if speaker == "None" or speaker == "none" then speaker = "" end
        style = num_of(read(request, "Style"))
    end

    -- Same request id + same text is the same shown line. A new request id is
    -- a new line even if its words happen to be identical.
    local key = tostring(request_id) .. "\n" .. text
    if key == last_dialogue_key then return end
    last_dialogue_key = key

    local kind = (speaker ~= "" or style == 1) and "dialogue" or "narration"
    append_event({ kind = kind, text = text, speaker = speaker ~= "" and speaker or nil })
end

-- ---------------------------------------------------------------------------
-- 2. Choices currently on screen. ChoiceListWidget.PreviewChoices is the
--    visible option text array. We do not read hidden results or select one.
-- ---------------------------------------------------------------------------

local last_choice_key = nil

local function widget_shown(widget)
    local in_viewport, visible = false, true
    local ok_v, got_v = pcall(function() return widget:IsInViewport() end)
    if ok_v then in_viewport = got_v == true end
    local ok_s, got_s = pcall(function() return widget:IsVisible() end)
    if ok_s then visible = got_s == true end
    return in_viewport and visible
end

local function poll_choices()
    local ok, widgets = pcall(FindAllOf, "BCS_ChoiceListWidget")
    if not ok or type(widgets) ~= "table" then return end
    local texts = {}
    local found_visible = false
    for _, widget in ipairs(widgets) do
        if valid(widget) and widget_shown(widget) then
            found_visible = true
            local ok_arr, choices = pcall(function() return widget.PreviewChoices end)
            if ok_arr and choices then
                local ok_n, count = pcall(function() return choices:GetArrayNum() end)
                count = ok_n and tonumber(count) or 0
                for i = 1, count do
                    local ok_c, item = pcall(function() return choices[i] end)
                    if ok_c then
                        local label = text_of(item)
                        if label ~= "" then texts[#texts + 1] = label end
                    end
                end
                if #texts > 0 then break end
            end
        end
    end
    if not found_visible or #texts == 0 then
        last_choice_key = nil
        return
    end
    local key = table.concat(texts, "\n---\n")
    if key == last_choice_key then return end
    last_choice_key = key
    for _, label in ipairs(texts) do
        append_event({ kind = "choice", text = label })
    end
end

-- ---------------------------------------------------------------------------
-- 2b. Left/right "hand" choices (UBCS_HandChoiceWidget). These are NOT the
--     BCS_ChoiceListWidget menus above; the story uses two hand buttons.
--     UINavComponent exposes its visible label through ComponentText.
--     If that label is not readable we log the widget tree to probe.log and
--     do not invent option text.
-- ---------------------------------------------------------------------------

local last_hand_key = nil
local last_hand_debug = nil
local last_hand_signature = nil
local hand_props_logged = false

local function widget_class_name(widget)
    local name = ""
    pcall(function() name = widget:GetClass():GetFName():ToString() end)
    return name ~= "" and name or "?"
end

local function log_property_names(widget, label)
    local names = {}
    pcall(function()
        widget:GetClass():ForEachProperty(function(prop)
            local ok_name, fname = pcall(function() return prop:GetFName() end)
            local name = ok_name and text_of(fname) or ""
            if name ~= "" then names[#names + 1] = name end
        end)
    end)
    log_line(label .. " props=" .. table.concat(names, ","))
end

local function hand_button_text(button)
    if not valid(button) then return "" end
    for _, key in ipairs({ "ComponentText", "NavText", "Text" }) do
        local value = text_of(read(button, key))
        if value ~= "" then return value end
    end
    return ""
end

-- The UINavComponent button's ComponentText is only a generic default
-- ("Button Text"). The actual localized hand labels live on the widget:
-- Text_Left / Text_Right. They can be FText or a text widget, so accept both.
local function hand_widget_label(widget, field)
    local value = read(widget, field)
    local text = text_of(value)
    if text ~= "" and text ~= "Button Text" then return text end
    if valid(value) then
        text = text_of(read(value, "Text"))
        if text ~= "" and text ~= "Button Text" then return text end
    end
    return ""
end

local function append_widget_tree_texts(widget, output)
    local ok_tree, tree = pcall(function() return widget.WidgetTree end)
    if not ok_tree or not tree then return end
    local ok_all, all = pcall(function() return tree.AllWidgets end)
    if not ok_all or not all then return end
    local ok_n, count = pcall(function() return all:GetArrayNum() end)
    count = ok_n and tonumber(count) or 0
    for i = 1, math.min(count, 300) do
        local ok_w, child = pcall(function() return all[i] end)
        if ok_w and valid(child) then
            local value = text_of(read(child, "Text"))
            if value ~= "" then output[#output + 1] = "TEXT:" .. value end
        end
    end
end

local function poll_hand_choices()
    local ok, widgets = pcall(FindAllOf, "BCS_HandChoiceWidget")
    if not ok or type(widgets) ~= "table" then return end
    local active = {}
    for _, widget in ipairs(widgets) do
        if valid(widget) and widget_shown(widget) then active[#active + 1] = widget end
    end
    local signature = tostring(#widgets) .. "/" .. tostring(#active)
    if signature ~= last_hand_signature then
        last_hand_signature = signature
        log_line("hand widgets total/visible=" .. signature)
    end
    if #active == 0 then
        last_hand_key = nil
        return
    end

    local widget = active[1]
    local left_button = read(widget, "NavButtonLeft")
    local right_button = read(widget, "NavButtonRight")
    local left = hand_widget_label(widget, "Text_Left")
    local right = hand_widget_label(widget, "Text_Right")
    if left == "" then
        left = hand_button_text(left_button)
        if left == "Button Text" then left = "" end
    end
    if right == "" then
        right = hand_button_text(right_button)
        if right == "Button Text" then right = "" end
    end
    if not hand_props_logged then
        hand_props_logged = true
        log_property_names(widget, "HAND")
        if valid(left_button) then log_property_names(left_button, "LEFT") end
        if valid(right_button) then log_property_names(right_button, "RIGHT") end
    end
    if left == "" or right == "" then
        local parts = {}
        if valid(left_button) then parts[#parts + 1] = "left=" .. widget_class_name(left_button) end
        if valid(right_button) then parts[#parts + 1] = "right=" .. widget_class_name(right_button) end
        append_widget_tree_texts(widget, parts)
        local debug = table.concat(parts, " | ")
        if debug ~= last_hand_debug then
            last_hand_debug = debug
            log_line("hand labels unavailable: " .. debug)
        end
        return
    end
    local key = left .. "\n---\n" .. right
    if key == last_hand_key then return end
    last_hand_key = key
    log_line("hand choices: " .. left .. " / " .. right)
    append_event({ kind = "choice", text = left })
    append_event({ kind = "choice", text = right })
end

-- ---------------------------------------------------------------------------
-- 2c. Tutorial / rule explanation dialogs currently on screen. The game's
--     UBCS_TutorialDialogWidget is also used for standalone game explanations
--     (e.g. the roulette survival intro). Read its visible title and body as
--     a system entry. Only visible dialogs are reported.
-- ---------------------------------------------------------------------------

local last_tutorial_key = nil

local function text_block_text(block)
    if not valid(block) then return "" end
    local value = text_of(read(block, "Text"))
    if value == "" then
        local ok_g, from_getter = pcall(function() return block:GetText() end)
        if ok_g then value = text_of(from_getter) end
    end
    return value
end

local function tutorial_dialog_text(widget)
    local title = text_block_text(read(widget, "Text_Title"))
    local subtitle = text_block_text(read(widget, "Text_SubTitle"))
    local body = text_block_text(read(widget, "Text_Body"))
    if title == "" and body == "" then
        title = text_of(read(widget, "PreviewTitle"))
        body = text_of(read(widget, "PreviewBody"))
    end
    local parts = {}
    if title ~= "" then parts[#parts + 1] = "【" .. title .. "】" end
    if subtitle ~= "" then parts[#parts + 1] = subtitle end
    if body ~= "" then parts[#parts + 1] = body end
    return table.concat(parts, "\n")
end

local function poll_tutorials()
    local ok, widgets = pcall(FindAllOf, "BCS_TutorialDialogWidget")
    if not ok or type(widgets) ~= "table" then return end
    local visible = {}
    for _, widget in ipairs(widgets) do
        if valid(widget) and widget_shown(widget) then
            local value = tutorial_dialog_text(widget)
            if value ~= "" then visible[#visible + 1] = value end
        end
    end
    if #visible == 0 then
        last_tutorial_key = nil
        return
    end
    local key = table.concat(visible, "\n---\n")
    if key == last_tutorial_key then return end
    last_tutorial_key = key
    log_line("tutorial/explanation captured (" .. tostring(#visible) .. ")")
    append_event({ kind = "system", text = key })
end

-- Other in-game explanations: ? help for a rule/soul, the hand/status checker,
-- and pages opened from the tips book. These are read only while their own
-- widget is actually visible, and are stored as system entries (not a wake
-- trigger on their own).
local last_help_dialog_key = nil

local function unwrap_value(value)
    if value ~= nil and type(value) == "userdata" then
        local ok, inner = pcall(function() return value:get() end)
        if ok then return inner end
    end
    return value
end

local function array_count(value)
    if not value then return 0 end
    local ok, count = pcall(function() return value:GetArrayNum() end)
    return ok and tonumber(count) or 0
end

local function array_items(value, max_items)
    local out = {}
    if not value then return out end
    for i = 1, math.min(array_count(value), max_items or 20) do
        local ok, item = pcall(function() return value[i] end)
        if ok then
            item = unwrap_value(item)
            if item ~= nil then out[#out + 1] = item end
        end
    end
    return out
end

local function tree_texts(widget)
    local result = {}
    local ok_tree, tree = pcall(function() return widget.WidgetTree end)
    if not ok_tree or not tree then return result end
    local ok_all, all = pcall(function() return tree.AllWidgets end)
    if not ok_all or not all then return result end
    for _, child in ipairs(array_items(all, 240)) do
        if valid(child) then
            local shown = true
            local ok_v, vis = pcall(function() return child:IsVisible() end)
            if ok_v then shown = vis == true end
            local ok_i, in_view = pcall(function() return child:IsInViewport() end)
            if ok_i then shown = shown and in_view == true end
            if shown then
                local value = text_block_text(child)
                if value ~= "" then
                    local duplicate = false
                    for _, existing in ipairs(result) do if existing == value then duplicate = true; break end end
                    if not duplicate then result[#result + 1] = value end
                end
            end
        end
    end
    return result
end

local function poll_help_dialogs()
    local classes = { "BCS_FamTrickHelpDialogWidget", "BCS_SoulTrickHelpDialogWidget", "BCS_HandCheckWidget" }
    local blocks = {}
    for _, class_name in ipairs(classes) do
        local ok, widgets = pcall(FindAllOf, class_name)
        if ok and type(widgets) == "table" then
            for _, widget in ipairs(widgets) do
                if valid(widget) and widget_shown(widget) then
                    local lines = tree_texts(widget)
                    if #lines > 0 then blocks[#blocks + 1] = table.concat(lines, "\n") end
                end
            end
        end
    end
    if #blocks == 0 then
        last_help_dialog_key = nil
        return
    end
    local key = table.concat(blocks, "\n---\n")
    if key == last_help_dialog_key then return end
    last_help_dialog_key = key
    log_line("help/hand-check text captured (" .. tostring(#key) .. " chars)")
    append_event({ kind = "system", text = key })
end

-- ---------------------------------------------------------------------------
-- 3. Small player-visible state snapshot. These are the drink meters, turn,
--    phase marker and event-scene flag. Hidden cup contents / future lines
--    are deliberately not read. State updates never auto-wake the companion.
-- ---------------------------------------------------------------------------

local last_state_key = nil
local previous_observed = nil
local loading_seen = false
local last_state_emit_at = 0
local achievement_summary = nil

local function actor_status(actor)
    if not valid(actor) then return nil end
    local ok, component = pcall(function() return actor.DrinkerStatus end)
    if not ok or not valid(component) then return nil end
    local result = {
        alcohol = num_of(read(component, "AlcoholCurrent")),
        max = num_of(read(component, "AlcoholMax")),
        busted = bool_of(read(component, "bBusted")),
        total_tp = num_of(read(component, "TotalTP")),
    }
    if result.alcohol == nil and result.max == nil and not result.busted then return nil end
    return result
end

local function append_unique(list, value)
    if value == nil or value == "" then return end
    for _, existing in ipairs(list) do if existing == value then return end end
    list[#list + 1] = value
end

local function asset_names(value, field)
    local names = {}
    for _, item in ipairs(array_items(value, 24)) do
        if valid(item) then append_unique(names, text_of(read(item, field or "ItemName"))) end
    end
    return names
end

-- Visible hand cards / active tricks. FBCS_RankedSkillData has SkillData and
-- Rank. Skills currently in the hand are player-visible; the full deck is not
-- read. Buff skills are listed separately as ongoing effects.
local function actor_skills(actor)
    local result = {}
    if not valid(actor) then return result end
    local ok, component = pcall(function() return actor.DrinkerSkill end)
    if not ok or not valid(component) then return result end
    for _, source in ipairs({ { "ActiveSkills", "hand" }, { "BuffSkills", "effect" } }) do
        local entries = array_items(read(component, source[1]), 24)
        for _, entry in ipairs(entries) do
            local data = read(entry, "SkillData")
            local name = text_of(read(data, "SkillName"))
            if name ~= "" then
                result[#result + 1] = {
                    name = name,
                    rank = num_of(read(entry, "Rank")),
                    group = source[2],
                }
            end
        end
    end
    return result
end

local function visible_cups(sub, player_actor, bartender_actor)
    local result = {}
    local handler = read(sub, "GlassPlacementHandler")
    if not valid(handler) then return result end
    for slot, glass in ipairs(array_items(read(handler, "GlassesOnBoard"), 5)) do
        if valid(glass) then
            local known = bool_of(read(glass, "bIsOpenedToPlayer")) or bool_of(read(glass, "bIsKnownToPlayer"))
            local item = { slot = slot, known = known }
            local selected = read(glass, "SelectedBy")
            if valid(selected) then
                if player_actor ~= nil and selected == player_actor then item.selected_by = "player"
                elseif bartender_actor ~= nil and selected == bartender_actor then item.selected_by = "goddess"
                else
                    local full = ""
                    pcall(function() full = selected:GetFullName() end)
                    if full:find("Player", 1, true) then item.selected_by = "player"
                    elseif full:find("Bartender", 1, true) then item.selected_by = "goddess"
                    else item.selected_by = "someone" end
                end
            end
            if known then
                local shown = text_of(read(glass, "GlassLabel"))
                if shown ~= "" then item.shown = shown end
                local drink = read(glass, "DrinkData")
                if valid(drink) then
                    item.name = text_of(read(drink, "DrinkName"))
                    local alcohol = num_of(read(drink, "Alcohol"))
                    local final_alcohol = num_of(read(drink, "FinalAlcohol"))
                    if final_alcohol == nil or final_alcohol == 0 then final_alcohol = alcohol end
                    item.alcohol = final_alcohol
                    item.is_special = bool_of(read(drink, "bIsSpecial"))
                end
                local effect = read(glass, "EffectToDrink")
                local multiplier = effect and num_of(read(effect, "Multiplier")) or nil
                if multiplier then item.multiplier = multiplier end
            end
            result[#result + 1] = item
        end
    end
    return result
end

local function exploration_state()
    local ok, search = pcall(FindFirstOf, "BCS_SearchModeSubsystem")
    if not ok or not valid(search) then return nil end
    local left = num_of(read(search, "CurrentCanSearchCount"))
    local total = num_of(read(search, "MaxSearchCount"))
    if left == nil and total == nil then return nil end
    local result = { searches_left = left, max_searches = total }
    -- Only the object the player is currently focusing; do not reveal hidden
    -- interactables or future search assignments.
    for _, obj in ipairs(array_items(read(search, "InteractObjects"), 80)) do
        if valid(obj) and bool_of(read(obj, "bIsFocused")) then
            local focus = text_of(read(obj, "FocusingText"))
            local action = text_of(read(obj, "InteractActionText"))
            if focus ~= "" then result.focused = focus end
            if action ~= "" then result.interact_action = action end
            break
        end
    end
    if (left == nil or left <= 0) and result.focused == nil then return nil end
    return result
end

local function key_item_ids()
    local ok, souls = pcall(FindFirstOf, "BCS_SoulSubsystem")
    if not ok or not valid(souls) then return {} end
    local result = {}
    local items = read(souls, "OwnedKeyItemIDs")
    for _, value in ipairs(array_items(items, 30)) do
        local id = text_of(unwrap_value(value))
        if id ~= "" then result[#result + 1] = id end
    end
    return result
end

local function read_number_method(obj, name)
    local ok, value = pcall(function() return obj[name](obj) end)
    return ok and num_of(value) or nil
end

local function same_values(a, b)
    return json_encode(a) == json_encode(b)
end

local SLOT_LABEL = { "左杯", "中杯", "右杯" }

local function describe_state_changes(prev, cur)
    local parts = {}
    local function add(text) parts[#parts + 1] = text end
    for _, seat in ipairs({ { "player", "你" }, { "goddess", "女神" } }) do
        local before, after = prev[seat[1]], cur[seat[1]]
        if before and after then
            if before.alcohol ~= after.alcohol then
                add(seat[2] .. "的醉酒值 " .. tostring(before.alcohol) .. " → " .. tostring(after.alcohol))
            end
            if before.max ~= after.max then
                add(seat[2] .. "的酒量上限 " .. tostring(before.max) .. " → " .. tostring(after.max))
            end
            if before.busted ~= after.busted and after.busted then add(seat[2] .. "醉倒了") end
            if before.total_tp ~= after.total_tp then
                add(seat[2] .. "的 TP " .. tostring(before.total_tp) .. " → " .. tostring(after.total_tp))
            end
        end
        if not same_values(before and before.hand or {}, after and after.hand or {}) then
            local names = {}
            for _, skill in ipairs(after and after.hand or {}) do names[#names + 1] = skill.name end
            add(seat[2] .. "的手牌：" .. (#names > 0 and table.concat(names, "、") or "无"))
        end
    end
    if prev.coins ~= cur.coins and prev.coins ~= nil and cur.coins ~= nil then
        add("硬币 " .. tostring(prev.coins) .. " → " .. tostring(cur.coins))
    end
    if prev.turn ~= cur.turn and prev.turn ~= nil and cur.turn ~= nil then
        add("回合计数 " .. tostring(prev.turn) .. " → " .. tostring(cur.turn))
    end
    if prev.event_scene ~= cur.event_scene then
        add(cur.event_scene and "进入剧情/事件场景" or "回到牌桌")
    end
    if not same_values(prev.drink_hand or {}, cur.drink_hand or {}) then
        local nums = {}
        for _, drink in ipairs(cur.drink_hand or {}) do
            -- The rack UI shows the Alcohol field (5/1/1 in the live check).
            -- FinalAlcohol stays 0 here and is not the displayed rack value.
            local n = drink.alcohol
            if n == nil then n = drink.final_alcohol end
            nums[#nums + 1] = n ~= nil and tostring(n) or "?"
        end
        if #nums > 0 then add("当前三种酒：" .. table.concat(nums, "、")) end
    end
    if not same_values(prev.fam_skills or {}, cur.fam_skills or {}) then
        local names = cur.fam_skills or {}
        add("当前梵诡：" .. (#names > 0 and table.concat(names, "、") or "无"))
    end
    local before_cups, after_cups = prev.cups or {}, cur.cups or {}
    for i, after in ipairs(after_cups) do
        local before = before_cups[i] or {}
        local label = SLOT_LABEL[i] or ("第" .. i .. "杯")
        if not before.known and after.known then
            local bits = {}
            if after.name and after.name ~= "" then bits[#bits + 1] = after.name end
            if after.shown then bits[#bits + 1] = "显示 " .. tostring(after.shown) end
            if not after.shown and after.alcohol ~= nil then bits[#bits + 1] = "度数 " .. tostring(after.alcohol) end
            if after.is_special then bits[#bits + 1] = "特殊酒" end
            add(label .. "已翻开" .. (#bits > 0 and ("：" .. table.concat(bits, "，")) or ""))
        end
        if before.selected_by ~= after.selected_by and after.selected_by ~= nil then
            add((after.selected_by == "player" and "你选了" or (after.selected_by == "goddess" and "女神选了" or "有人选了")) .. label)
        end
    end
    local before_count, after_count = #(prev.cups or {}), #(cur.cups or {})
    if before_count ~= after_count and before_count > 0 then
        add("桌面酒杯数 " .. tostring(before_count) .. " → " .. tostring(after_count))
    end
    local before_ex, after_ex = prev.exploration, cur.exploration
    if before_ex and after_ex then
        if before_ex.searches_left ~= after_ex.searches_left then
            add("剩余搜查次数 " .. tostring(before_ex.searches_left) .. " → " .. tostring(after_ex.searches_left))
        end
    end
    return #parts > 0 and ("状态变化：" .. table.concat(parts, "；") .. "。") or nil
end

-- ---------------------------------------------------------------------------
-- 3b. Current on-screen text. This is the "sit next to the player" view: every
--     visible TextBlock (including card effect descriptions, hovered help,
--     menus and short HUD labels) is included in game_state, without OCR.
--     A widget is included only if its own visibility, the visibility of all
--     its parents, and its owning UUserWidget in-viewport state all agree.
--     Text is captured as a snapshot; it does not wake the companion.
-- ---------------------------------------------------------------------------

local latest_visible_text = nil
local last_visible_signature = nil
local last_visible_values = {}
local visible_scan_count = 0

local function text_widget_shown(block)
    local node = block
    for _ = 1, 16 do
        local ok_visible, is_visible = pcall(function() return node:IsVisible() end)
        if ok_visible and is_visible ~= true then return false end
        local ok_parent, parent = pcall(function() return node:GetParent() end)
        if not ok_parent or parent == nil then break end
        node = parent
    end
    local owner = block
    for _ = 1, 12 do
        local ok_outer, outer = pcall(function() return owner:GetOuter() end)
        if not ok_outer or outer == nil then break end
        owner = outer
        local ok_view, in_view = pcall(function() return owner:IsInViewport() end)
        if ok_view then
            if in_view ~= true then return false end
            local ok_visible, is_visible = pcall(function() return owner:IsVisible() end)
            if ok_visible and is_visible ~= true then return false end
            break
        end
    end
    return true
end

local function scan_visible_text()
    local texts = {}
    -- RichTextBlock carries rule names / descriptions (rich text with inline
    -- emphasis). It is not a subclass of TextBlock, so it must be listed too.
    for _, class_name in ipairs({ "TextBlock", "RichTextBlock", "BCS_FitTextBlock", "BCS_ButtonGuideGlyph" }) do
        local ok, objects = pcall(FindAllOf, class_name)
        if ok and type(objects) == "table" then
            for _, block in ipairs(objects) do
                if valid(block) and text_widget_shown(block) then
                    local value = text_block_text(block)
                    if value ~= "" then append_unique(texts, value) end
                end
            end
        end
    end
    if #texts > 140 then texts = { table.unpack(texts, 1, 140) } end
    local signature = table.concat(texts, "\n")
    if signature ~= last_visible_signature then
        local previous_values = {}
        for _, value in ipairs(last_visible_values) do previous_values[value] = true end
        local newly_visible = {}
        for _, value in ipairs(texts) do
            if not previous_values[value] then newly_visible[#newly_visible + 1] = value end
        end
        last_visible_signature = signature
        last_visible_values = texts
        log_line("visible text changed (" .. tostring(#texts) .. " blocks)")
        -- Everything the player can read on screen is part of the story log,
        -- not just a game_state snapshot. New text is an ordinary event: it
        -- is returned by game_read and counts toward the normal quiet-window
        -- threshold. Exact duplicates already delivered (dialogue, choices,
        -- help, earlier screen text) are skipped.
        for _, value in ipairs(newly_visible) do
            local key = text_event_key(value)
            if key ~= "" and not emitted_text_keys[key] then
                append_event({
                    kind = "event",
                    tag = "visible_text",
                    priority = "normal",
                    text = value,
                })
            end
        end
    end
    return texts
end

-- The three drinks currently offered on the rack, in display order. This is
-- only the visible player's drink hand, not the full deck. The UI displays
-- these numbers; giving them to the companion lets him reason about a rack
-- choice without needing a screenshot.
local function offered_drinks(sub)
    local result = {}
    local list = nil
    -- Cortico's public field notes identify MainGameSubsystem.DrinkDeck as
    -- the currently presented bottle rack. PlayerDrinkHand is kept as a
    -- fallback for another snapshot. Only take a small array (not a whole deck).
    for _, field in ipairs({ "DrinkDeck", "PlayerDrinkHand" }) do
        local candidate = read(sub, field)
        local count = array_count(candidate)
        if count > 0 and count <= 8 then
            list = candidate
            break
        end
    end
    for _, drink in ipairs(array_items(list, 8)) do
        if valid(drink) then
            local name = text_of(read(drink, "DrinkName"))
            result[#result + 1] = {
                name = name ~= "" and name or nil,
                alcohol = num_of(read(drink, "Alcohol")),
                is_special = bool_of(read(drink, "bIsSpecial")),
            }
        end
    end
    return result
end

-- Real hand cards live in the player progress subsystem. Do not expose a
-- face-down card's identity (it is hidden by the game's shuffle effect).
local function player_hand_cards(progress)
    local result = {}
    if not valid(progress) then return result end
    for _, card in ipairs(array_items(read(progress, "CurrentSkillItems"), 24)) do
        if valid(card) then
            local face_down = bool_of(read(card, "bIsFaceDown"))
            local entry
            if face_down then
                entry = { name = "背面朝上的牌", face_down = true }
            else
                entry = {
                    name = text_of(read(card, "ItemName")),
                    is_special = bool_of(read(card, "bIsSpecial")),
                }
            end
            entry.sealed = bool_of(read(card, "bIsSealed"))
            result[#result + 1] = entry
        end
    end
    return result
end

local function poll_state()
    local ok, sub = pcall(FindFirstOf, "BCS_MainGameSubsystem")
    if not ok or not valid(sub) then return end

    local player_actor = read(sub, "Player")
    local bartender_actor = read(sub, "Bartender")
    local player = actor_status(player_actor)
    local goddess = actor_status(bartender_actor)
    local state = {
        game = "酒鬼女神的酒诡",
        in_session = player ~= nil,
    }
    if player ~= nil then
        -- The on-screen TURN counter is one-based; the internal field is
        -- zero-based. Do not tell the model "turn 0" while the screen says 1.
        local turn = num_of(read(sub, "CurrentTurn"))
        if turn ~= nil then state.turn = turn + 1 end
        state.event_scene = bool_of(read(sub, "bIsEventScene"))
        state.player = player
        state.goddess = goddess
        local fam_skills = asset_names(read(sub, "CurrentFamSkills"), "ItemName")
        local current_fam = read(sub, "CurrentFamSkill")
        if valid(current_fam) then append_unique(fam_skills, text_of(read(current_fam, "ItemName"))) end
        if #fam_skills > 0 then state.fam_skills = fam_skills end
        local gauge = num_of(read(sub, "FamRuleGauge"))
        if gauge ~= nil then state.fam_rule_gauge = gauge end
        local gauge_max = read_number_method(sub, "GetFamRuleGaugeMax")
        if gauge_max ~= nil then state.fam_rule_gauge_max = gauge_max end
        local ok_progress, progress = pcall(FindFirstOf, "BCS_PlayerProgressSubsystem")
        if ok_progress and valid(progress) then
            local ok_loading, loading = pcall(function() return progress:IsLoading() end)
            if ok_loading and loading == true then
                loading_seen = true
                return
            end
            if loading_seen then
                loading_seen = false
                append_event({
                    kind = "event", tag = "timeline_reset", priority = "milestone",
                    text = "玩家刚刚读档或重新载入了进度。请把刚才聊天里那些比当前存档更靠后的进度当作没有发生，只以现在读到的状态和之后的新内容为准。",
                })
            end
            state.coins = num_of(read(progress, "CurrentCoins"))
            state.player_level = num_of(read(progress, "CurrentPlayerLevel"))
            state.player.hand = player_hand_cards(progress)
        end
        local cups = visible_cups(sub, player_actor, bartender_actor)
        if #cups > 0 then state.cups = cups end
        local hand = offered_drinks(sub)
        -- DrinkDeck stays populated after a choice/rule screen too. Only report
        -- it while the rack buttons are on screen (「就是它了」 is unique to the
        -- offered-rack screen). Otherwise hide the stale array entirely.
        local rack_ui_active = last_hand_key ~= nil and last_hand_key:find("就是它了", 1, true) ~= nil
        if #hand > 0 and #cups == 0 and rack_ui_active then state.drink_hand = hand end
        local ex = exploration_state()
        if ex ~= nil then state.exploration = ex end
        local key_items = key_item_ids()
        if #key_items > 0 then state.owned_key_items = key_items end
    end
    if achievement_summary ~= nil then state.achievements = achievement_summary end
    visible_scan_count = visible_scan_count + 1
    if latest_visible_text == nil or visible_scan_count % 3 == 0 then
        latest_visible_text = scan_visible_text()
    end
    if latest_visible_text and #latest_visible_text > 0 then state.visible_text = latest_visible_text end
    local previous = previous_observed
    previous_observed = state.in_session and state or nil
    local key = json_encode(state)
    local changed = key ~= last_state_key
    local now_seconds = os.time()
    if not changed and now_seconds - last_state_emit_at < 5 then return end
    last_state_key = key
    last_state_emit_at = now_seconds
    if changed and previous ~= nil and state.in_session then
        local message = describe_state_changes(previous, state)
        if message ~= nil then
            append_event({ kind = "event", tag = "state_change", priority = "minor", text = message })
        end
    end
    if append_event({ kind = "state", state = state, source = SOURCE }) and state.in_session then
        if changed then log_line("state updated: " .. key:sub(1, 900)) else log_line("state heartbeat") end
    end
end

-- ---------------------------------------------------------------------------
-- 4. Achievements polled from the game's own achievement subsystem. The
--    Unlock() hook registered successfully earlier but was not invoked when
--    real achievements popped, so do not rely on it. Read the definition IDs,
--    ask IsUnlocked(id), and only fetch names/descriptions for unlocked ones.
--    Seen IDs are stored locally so restarts do not re-announce old ones.
--    An achievement is an ordinary event (never an auto-wake by itself).
-- ---------------------------------------------------------------------------

local seen_achievements = {}
local achievement_definitions = nil
local achievement_poll_count = 0
local achievement_last_logged_count = -1
local ACHIEVEMENT_SEEN_PATH = BASE .. "achievements_seen.txt"
local achievement_probe_logged = false
local achievement_def_inspected = false
local current_unlocked_achievements = {}
local current_unlocked_by_id = {}
local last_unlocked_count_logged = -1

local function load_seen_achievements()
    local ok, file = pcall(io.open, ACHIEVEMENT_SEEN_PATH, "r")
    if ok and file then
        for line in file:lines() do
            local id = trim(line)
            if id ~= "" then seen_achievements[id] = true end
        end
        file:close()
    end
end

local function mark_achievement_seen(id)
    local ok, file = pcall(io.open, ACHIEVEMENT_SEEN_PATH, "a")
    if ok and file then
        pcall(function() file:write(id .. "\n"); file:flush() end)
        pcall(file.close, file)
    end
end

local function load_achievement_definitions(subsystem)
    local ok, value = pcall(function() return subsystem:GetDefinitions() end)
    if not ok then
        log_line("achievement GetDefinitions failed: " .. tostring(value))
        return {}
    end
    local defs = {}
    if type(value) == "table" then
        -- GetDefinitions() returns LocalUnrealParam wrappers, not raw structs.
        for _, definition in ipairs(value) do defs[#defs + 1] = unwrap_value(definition) end
    else
        defs = array_items(value, 200)
    end
    if #defs ~= achievement_last_logged_count then
        achievement_last_logged_count = #defs
        log_line("achievement definitions available: " .. tostring(#defs))
    end
    return defs
end

local function poll_achievements()
    achievement_poll_count = achievement_poll_count + 1
    if achievement_poll_count % 4 ~= 1 then return end
    local ok_sub, subsystem = pcall(FindFirstOf, "BCS_AchievementSubsystem")
    if not ok_sub or not valid(subsystem) then return end
    if achievement_definitions == nil then
        achievement_definitions = load_achievement_definitions(subsystem)
    end
    if type(achievement_definitions) ~= "table" or #achievement_definitions == 0 then return end
    if not achievement_def_inspected then
        achievement_def_inspected = true
        local sample = achievement_definitions[1]
        local ok_id, raw_id = pcall(function() return sample.ID end)
        local description = "achievement def sample: type=" .. type(sample) .. " value=" .. tostring(sample):sub(1, 140)
            .. " id_ok=" .. tostring(ok_id) .. " id_type=" .. type(raw_id) .. " id=" .. tostring(raw_id):sub(1, 120)
        if type(sample) == "table" then
            local keys = {}
            for key in pairs(sample) do keys[#keys + 1] = tostring(key) end
            table.sort(keys)
            description = description .. " keys=" .. table.concat(keys, ","):sub(1, 240)
        end
        log_line(description)
    end

    for _, definition in ipairs(achievement_definitions) do
        local unlocked_id = text_of(unwrap_value(read(definition, "ID")))
        if unlocked_id ~= "" then
            local ok_fname, fname = pcall(FName, unlocked_id)
            if ok_fname and fname then
                local ok_unlocked, is_unlocked = pcall(function() return subsystem:IsUnlocked(fname) end)
                if not achievement_probe_logged then
                    achievement_probe_logged = true
                    log_line("achievement probe: id=" .. unlocked_id .. " ok=" .. tostring(ok_unlocked)
                        .. " type=" .. type(is_unlocked) .. " value=" .. tostring(is_unlocked))
                end
                if ok_unlocked and (is_unlocked == true or is_unlocked == 1) then
                    local entry = current_unlocked_by_id[unlocked_id]
                    if entry == nil then
                        local display_name = ""
                        local description = ""
                        local ok_dn, name_value = pcall(function() return subsystem:GetDisplayName(fname) end)
                        if ok_dn then display_name = text_of(name_value) end
                        local ok_desc, desc_value = pcall(function() return subsystem:GetDescription(fname) end)
                        if ok_desc then description = text_of(desc_value) end
                        entry = {
                            name = display_name ~= "" and display_name or unlocked_id,
                            description = description,
                        }
                        current_unlocked_by_id[unlocked_id] = entry
                        current_unlocked_achievements[#current_unlocked_achievements + 1] = entry
                    end
                    if not seen_achievements[unlocked_id] then
                        seen_achievements[unlocked_id] = true
                        mark_achievement_seen(unlocked_id)
                        local label = entry.name
                        local text = "成就解锁：" .. label
                        if entry.description ~= "" then text = text .. "——" .. entry.description end
                        log_line("achievement recorded: " .. unlocked_id .. " / " .. label)
                        append_event({
                            kind = "event",
                            tag = "achievement_unlocked",
                            priority = "normal",
                            text = text,
                        })
                    end
                end
            end
        end
    end
    achievement_summary = {
        game = "酒鬼女神的酒诡",
        game_id = "pukey-goddess",
        unlocked_count = #current_unlocked_achievements,
        total_count = #achievement_definitions,
        unlocked = current_unlocked_achievements,
    }
    if #current_unlocked_achievements ~= last_unlocked_count_logged then
        last_unlocked_count_logged = #current_unlocked_achievements
        log_line("achievements unlocked now: " .. tostring(#current_unlocked_achievements) .. "/" .. tostring(#achievement_definitions))
    end
end

local function tick()
    local ok, why = pcall(poll_dialogue)
    if not ok then log_error("dialogue", why) end
    ok, why = pcall(poll_choices)
    if not ok then log_error("choices", why) end
    ok, why = pcall(poll_hand_choices)
    if not ok then log_error("hand choices", why) end
    ok, why = pcall(poll_tutorials)
    if not ok then log_error("tutorial dialogs", why) end
    ok, why = pcall(poll_help_dialogs)
    if not ok then log_error("help dialogs", why) end
    ok, why = pcall(poll_state)
    if not ok then log_error("state", why) end
    ok, why = pcall(poll_achievements)
    if not ok then log_error("achievements", why) end
    return false
end

log_line("adapter loaded; events=" .. EVENTS_PATH .. "; poll_ms=" .. tostring(POLL_MS))
load_seen_achievements()
append_event({ kind = "event", tag = "adapter_attached", priority = "normal", text = "只读游戏读取桥已连上。" })

local handle = LoopInGameThreadWithDelay(POLL_MS, tick)
log_line("poll loop started: " .. tostring(handle))
