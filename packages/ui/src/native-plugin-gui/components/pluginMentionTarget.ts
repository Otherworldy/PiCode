import {createContext,useContext} from "react";
import type {PluginGuiMentionItem} from "../contract.js";
export type PluginMentionSelection=(item:PluginGuiMentionItem)=>boolean|Promise<boolean>;
export const PluginMentionTarget=createContext<PluginMentionSelection|null>(null);
export const usePluginMentionTarget=()=>useContext(PluginMentionTarget);
