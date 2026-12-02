using System;
using System.Linq;
using System.Reflection;

namespace StardewAgentBridge
{
    /// <summary>
    /// Small reflection helpers. Used for game members that changed between versions or are private
    /// (menu internals, fishing rod state), so one renamed field does not break the whole build.
    /// Net fields (Netcode.NetInt etc.) are unwrapped to their Value.
    /// </summary>
    internal static class R
    {
        private const BindingFlags Inst = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        private const BindingFlags Stat = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;

        /// <summary>Read the first existing field / property / parameterless method among <paramref name="names"/>.</summary>
        public static object Get(object obj, params string[] names)
        {
            if (obj == null) return null;
            foreach (string name in names)
            {
                for (Type t = obj.GetType(); t != null; t = t.BaseType)
                {
                    if (TryRead(t, obj, name, Inst, out object value)) return Unwrap(value);
                }
            }
            return null;
        }

        public static object GetStatic(Type type, params string[] names)
        {
            foreach (string name in names)
            {
                for (Type t = type; t != null; t = t.BaseType)
                {
                    if (TryRead(t, null, name, Stat, out object value)) return Unwrap(value);
                }
            }
            return null;
        }

        public static T Get<T>(object obj, params string[] names)
        {
            object v = Get(obj, names);
            if (v is T t) return t;
            if (v == null) return default;
            try { return (T)Convert.ChangeType(v, typeof(T)); } catch { return default; }
        }

        private static bool TryRead(Type t, object obj, string name, BindingFlags flags, out object value)
        {
            value = null;
            FieldInfo f = t.GetField(name, flags);
            if (f != null) { value = f.GetValue(obj); return true; }
            PropertyInfo p = t.GetProperty(name, flags);
            if (p != null && p.GetIndexParameters().Length == 0 && p.CanRead) { value = p.GetValue(obj); return true; }
            MethodInfo m = t.GetMethod(name, flags, null, Type.EmptyTypes, null);
            if (m != null && m.ReturnType != typeof(void)) { value = m.Invoke(obj, null); return true; }
            return false;
        }

        /// <summary>Set a field or property (or the Value of a Net field). Returns false if not found.</summary>
        public static bool Set(object obj, string name, object value)
        {
            if (obj == null) return false;
            for (Type t = obj.GetType(); t != null; t = t.BaseType)
            {
                FieldInfo f = t.GetField(name, Inst);
                if (f != null)
                {
                    object cur = f.GetValue(obj);
                    if (cur != null && IsNet(cur.GetType())) return SetNet(cur, value);
                    f.SetValue(obj, ConvertTo(value, f.FieldType));
                    return true;
                }
                PropertyInfo p = t.GetProperty(name, Inst);
                if (p != null && p.GetIndexParameters().Length == 0)
                {
                    if (p.CanWrite) { p.SetValue(obj, ConvertTo(value, p.PropertyType)); return true; }
                    object cur = p.GetValue(obj);
                    if (cur != null && IsNet(cur.GetType())) return SetNet(cur, value);
                }
            }
            return false;
        }

        public static bool SetStatic(Type type, string name, object value)
        {
            for (Type t = type; t != null; t = t.BaseType)
            {
                FieldInfo f = t.GetField(name, Stat);
                if (f != null) { f.SetValue(null, ConvertTo(value, f.FieldType)); return true; }
                PropertyInfo p = t.GetProperty(name, Stat);
                if (p != null && p.CanWrite) { p.SetValue(null, ConvertTo(value, p.PropertyType)); return true; }
            }
            return false;
        }

        /// <summary>Call the first method named <paramref name="name"/> whose parameter count matches.</summary>
        public static bool TryCall(object obj, string name, out object result, params object[] args)
        {
            result = null;
            if (obj == null) return false;
            for (Type t = obj.GetType(); t != null; t = t.BaseType)
            {
                foreach (MethodInfo m in t.GetMethods(Inst).Where(m => m.Name == name))
                {
                    ParameterInfo[] ps = m.GetParameters();
                    if (!Fits(ps, args)) continue;
                    result = m.Invoke(obj, Fill(ps, args));
                    return true;
                }
            }
            return false;
        }

        public static object Call(object obj, string name, params object[] args)
        {
            TryCall(obj, name, out object result, args);
            return result;
        }

        public static bool TryCallStatic(Type type, string name, out object result, params object[] args)
        {
            result = null;
            for (Type t = type; t != null; t = t.BaseType)
            {
                foreach (MethodInfo m in t.GetMethods(Stat).Where(m => m.Name == name))
                {
                    ParameterInfo[] ps = m.GetParameters();
                    if (!Fits(ps, args)) continue;
                    result = m.Invoke(null, Fill(ps, args));
                    return true;
                }
            }
            return false;
        }

        // Accept methods with extra optional parameters, and arguments whose runtime type fits.
        private static bool Fits(ParameterInfo[] ps, object[] args)
        {
            if (args.Length > ps.Length) return false;
            for (int i = 0; i < ps.Length; i++)
            {
                if (i >= args.Length) { if (!ps[i].IsOptional) return false; continue; }
                if (args[i] == null) { if (ps[i].ParameterType.IsValueType && Nullable.GetUnderlyingType(ps[i].ParameterType) == null) return false; continue; }
                Type pt = ps[i].ParameterType;
                if (!pt.IsInstanceOfType(args[i]) && !(IsNumeric(pt) && IsNumeric(args[i].GetType()))) return false;
            }
            return true;
        }

        private static object[] Fill(ParameterInfo[] ps, object[] args)
        {
            object[] full = new object[ps.Length];
            for (int i = 0; i < ps.Length; i++)
                full[i] = i < args.Length ? ConvertTo(args[i], ps[i].ParameterType) : ps[i].DefaultValue == DBNull.Value ? null : ps[i].DefaultValue;
            return full;
        }

        private static bool IsNumeric(Type t) => t == typeof(int) || t == typeof(float) || t == typeof(double) || t == typeof(long) || t == typeof(short) || t == typeof(byte);

        private static object ConvertTo(object value, Type type)
        {
            if (value == null || type.IsInstanceOfType(value)) return value;
            try { return Convert.ChangeType(value, Nullable.GetUnderlyingType(type) ?? type); } catch { return value; }
        }

        /// <summary>
        /// The Value property of a single-value net field (NetInt, NetString, NetPoint, NetRef...), found on its
        /// NetFieldBase&lt;T, TSelf&gt; ancestor; null for anything else, including net collections. (NetField also
        /// implements IEnumerable&lt;T&gt;, so "is not enumerable" cannot be used to tell fields from collections.)
        /// </summary>
        private static PropertyInfo NetValue(Type t)
        {
            if (t.Namespace != "Netcode") return null;
            for (Type b = t; b != null; b = b.BaseType)
            {
                if (b.IsGenericType && b.GetGenericTypeDefinition().Name == "NetFieldBase`2")
                    return b.GetProperty("Value", BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly);
            }
            return null;
        }

        private static bool IsNet(Type t) => NetValue(t) != null;

        private static bool SetNet(object net, object value)
        {
            PropertyInfo p = NetValue(net.GetType());
            if (p == null || !p.CanWrite) return false;
            p.SetValue(net, ConvertTo(value, p.PropertyType));
            return true;
        }

        /// <summary>Net fields (NetInt, NetString, NetRef...) → their Value; everything else unchanged.</summary>
        public static object Unwrap(object v)
        {
            if (v == null) return null;
            Type t = v.GetType();
            if (IsNet(t))
            {
                try { return NetValue(t).GetValue(v); } catch { return v; }
            }
            return v;
        }
    }
}
