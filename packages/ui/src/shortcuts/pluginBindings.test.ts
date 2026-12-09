import {describe,expect,it} from "vitest";
import {SHORTCUT_COMMANDS,type ShortcutCommandEntry,type ShortcutCommandId} from "@picode/shared";
import {checkShortcutBindingConflict,buildShortcutOverridesAfterSteal} from "./conflicts.js";
import {matchesShortcutBinding,resolveEffectiveShortcutBindings} from "./bindings.js";
const id=("plugin:"+"a".repeat(64)+":open-review") as ShortcutCommandId,other=("plugin:"+"b".repeat(64)+":open-review") as ShortcutCommandId;
const commands:ShortcutCommandEntry[]=[...SHORTCUT_COMMANDS,...[id,other].map(id=>({id,channel:"window" as const,defaultBindings:[]}))];
describe("explicit plugin key bindings",()=>{it("shares physical conflicts, IME, reserved keys and no defaults with the existing shortcut owner",()=>{
 const overrides={[id]:["CmdOrCtrl+Shift+y"]}, options={commands,platformInfo:{platform:"Win32"}};
 expect(resolveEffectiveShortcutBindings(overrides)[id]).toEqual(overrides[id]);
 expect(resolveEffectiveShortcutBindings({})[other]??[]).toEqual([]);
 expect(checkShortcutBindingConflict(other,"Ctrl+Shift+y",overrides,options)?.ownerCommandId).toBe(id);
 expect(checkShortcutBindingConflict(other,"CmdOrCtrl+c",{},options)?.kind).toBe("reserved");
 const stolen=buildShortcutOverridesAfterSteal(overrides,other,"Ctrl+Shift+y",options);
 expect(stolen[id]).toEqual([]);expect(stolen[other]).toEqual(["Ctrl+Shift+y"]);
 expect(matchesShortcutBinding({key:"Y",ctrlKey:true,shiftKey:true,metaKey:false,altKey:false,isComposing:true},"Ctrl+Shift+y")).toBe(false);
});});
