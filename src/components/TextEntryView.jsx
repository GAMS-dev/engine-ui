import { useState, useContext, useEffect } from 'react';
import { useParams } from 'react-router';
import axios from 'axios';
import { getResponseError } from '../util/util';
import AlertContext from '../contexts/AlertContext';

const TextEntryView = ({ textEntries, server }) => {
  const [, setAlertMsg] = useContext(AlertContext);

  const [cache, setCache] = useState([]);
  const [teContent, setTeContent] = useState('');
  const { token } = useParams();
  const [truncationFlag, setTruncationFlag] = useState(false);
  const viewCharLimit = 1000000;
  const [entryIndex, setEntryIndex] = useState(0);

  useEffect(() => {
    /*{
      entry_name: "Select text entry",
      entry_value: "You will see here",
      entry_size: 17
    }*/
    if (cache[entryIndex] && cache[entryIndex].entry_value !== undefined) {
      setTruncationFlag(cache[entryIndex].entry_size > viewCharLimit);
      setTeContent(cache[entryIndex].entry_value);
      return;
    }

    const fetchTextEntry = async () => {
      let teReq;
      try {
        teReq = await axios.get(
          `${server}/jobs/${encodeURIComponent(token)}/text-entry`,
          {
            params: {
              length: viewCharLimit + 1,
              entry_name: textEntries[entryIndex].entry_name,
            },
          },
        );
      } catch (err) {
        setAlertMsg(
          `A problem has occurred while retrieving the text entry. Error message: ${getResponseError(err)}.`,
        );
        return;
      }

      // Extract values directly from the API response into local variables
      const entryValue =
        teReq.data.entry_value == null ? '' : teReq.data.entry_value;
      const entrySize =
        teReq.data.entry_value == null ? 0 : teReq.data.entry_value.length;

      setTruncationFlag(entrySize > viewCharLimit);
      setTeContent(entryValue);

      setCache((currCache) => {
        const newCache = [...currCache]; // Create a shallow copy first!
        newCache[entryIndex] = {
          entry_size: entrySize,
          entry_value: entryValue,
        };
        return newCache;
      });
    };

    fetchTextEntry();
  }, [
    entryIndex,
    server,
    cache,
    setCache,
    setTeContent,
    setAlertMsg,
    textEntries,
    token,
  ]);

  return (
    <form action="" className="table-card">
      <table className="table table-sm">
        <thead className="table-header-primary">
          <tr>
            <th className="text-center">Text Entries</th>
          </tr>
        </thead>
      </table>
      <div className="p-3">
        <div className="mb-3">
          <select
            name="text_entry_sel"
            id="text_entry_sel"
            className="form-control form-select"
            onChange={(e) => setEntryIndex(e.target.selectedIndex)}
          >
            {textEntries.map((e) => (
              <option key={e.entry_name} value={e.entry_value}>
                {e.entry_name}
              </option>
            ))}
          </select>
        </div>
        <div className="mb-0">
          <label htmlFor="exampleFormControlTextarea1">Value</label>
          {truncationFlag && (
            <div>
              <small className="text-danger">
                The text entry is too large to be displayed here and was
                truncated to {viewCharLimit} characters. Download the text entry
                to see the entire content.
              </small>
            </div>
          )}
          <textarea
            className="form-control text-monospace nowrap"
            id="exampleFormControlTextarea1"
            rows="15"
            value={teContent}
            readOnly
          ></textarea>
        </div>
      </div>
    </form>
  );
};

export default TextEntryView;
